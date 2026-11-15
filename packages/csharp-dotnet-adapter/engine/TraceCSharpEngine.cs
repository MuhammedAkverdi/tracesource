using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Reflection;
using System.Security.Cryptography;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Trace.CSharpEngine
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

        static void Main(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);

            if (args.Length > 0 && args[0] == "--version")
            {
                Console.WriteLine("TraceCSharpEngine 1.0.0");
                return;
            }

            // Interactive line-by-line mode
            Console.WriteLine("READY");
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                line = line.Trim().Trim('\uFEFF');
                if (string.IsNullOrEmpty(line)) continue;
                if (line == "exit" || line == "quit") break;

                JToken requestId = null;
                try
                {
                    var request = JObject.Parse(line);
                    var id = request["id"];
                    requestId = id;
                    var action = (string)request["action"];

                    // References never leak from a previous analyzer/verifier request.
                    s_packageReferences = ReadPackageReferences(request["packageReferences"] as JArray);
                    s_packageReferenceInputs = request["packageReferences"] as JArray;
                    s_projectCompilation = request["projectCompilation"] as JObject;
                    s_projectModels = new Dictionary<SyntaxTree, CSharpCompilation>();
                    s_packageClosureSha256 = (string)request["packageClosureSha256"];
                    s_referenceAuthority = (string)request["referenceAuthority"];
                    if (s_packageClosureSha256 != null && request["filesRef"] == null &&
                        (string)request["packageTargetFramework"] != Path.GetFileName(Environment.GetEnvironmentVariable("FACADE_DIR")))
                        throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: TARGET_FRAMEWORK_UNAVAILABLE");

                    JObject response = new JObject();
                    if (id != null) response["id"] = id;

                    if (action == "ping")
                    {
                        response["status"] = "ok";
                        response["result"] = new JObject { ["pong"] = true };
                    }
                    else if (action == "analyze")
                    {
                        var filesToken = (JArray)request["files"];
                        var result = Analyze(filesToken);
                        response["status"] = "ok";
                        response["result"] = result;
                    }
                    else if (action == "verify_node")
                    {
                        var claim = (JObject)request["claim"];
                        var filesToken = (JArray)request["files"];
                        var result = ClaimHasUnsafeDecodingLoss(claim, UnsafeDecodingFiles(filesToken))
                            ? Reject("CSHARP_SOURCE_DECODING_UNVERIFIED") : VerifyNode(claim, filesToken);
                        response["status"] = "ok";
                        response["result"] = result;
                    }
                    else if (action == "reference_model")
                    {
                        response["status"] = "ok";
                        response["result"] = ReferenceModel(request["files"] as JArray, request["ownedFiles"] as JArray, request["probeTypes"] as JArray);
                    }
                    else if (action == "load_verification_files")
                    {
                        response["status"] = "ok";
                        response["result"] = LoadVerificationFiles((JArray)request["files"]);
                    }
                    else if (action == "verify_relation")
                    {
                        var claim = (JObject)request["claim"];
                        var filesRef = request["filesRef"];
                        JObject result;
                        if (filesRef != null)
                        {
                            // V12.3: reference to the loaded verifier snapshot; anything but
                            // an exact match (or a request that also carries files) proves nothing.
                            var snapshot = s_verificationSnapshot;
                            string refSha256 = (filesRef as JObject)?["sha256"]?.Type == JTokenType.String ? (string)filesRef["sha256"] : null;
                            if (request["files"] != null || snapshot == null || refSha256 == null || refSha256 != snapshot.Sha256 ||
                                s_packageClosureSha256 != snapshot.PackageClosureSha256)
                            {
                                result = Reject("VERIFICATION_FILES_REF_UNRESOLVED");
                            }
                            else
                            {
                                ValidatePackageReferenceBytes(snapshot.PackageReferenceInputs);
                                s_packageReferences = snapshot.PackageReferences;
                                s_referenceAuthority = snapshot.ReferenceAuthority;
                                s_projectCompilation = snapshot.ProjectCompilation;
                                result = ClaimHasUnsafeDecodingLoss(claim, snapshot.UnsafeDecodingFiles)
                                    ? Reject("CSHARP_SOURCE_DECODING_UNVERIFIED") : VerifyRelation(claim, snapshot.FilesToken, snapshot);
                            }
                        }
                        else
                        {
                            var filesToken = (JArray)request["files"];
                            result = ClaimHasUnsafeDecodingLoss(claim, UnsafeDecodingFiles(filesToken))
                                ? Reject("CSHARP_SOURCE_DECODING_UNVERIFIED") : VerifyRelation(claim, filesToken);
                        }
                        response["status"] = "ok";
                        response["result"] = result;
                    }
                    else
                    {
                        response["status"] = "error";
                        response["error"] = "Unknown action: " + action;
                    }

                    Console.WriteLine(response.ToString(Formatting.None));
                }
                catch (Exception ex)
                {
                    var err = new JObject();
                    // Echo the request id so the caller rejects this request immediately
                    // instead of waiting for its timeout (BANK HOTFIX 005).
                    if (requestId != null) err["id"] = requestId;
                    err["status"] = "error";
                    err["error"] = ex.GetType().Name + ": " + ex.Message;
                    Console.WriteLine(err.ToString(Formatting.None));
                }
            }
        }

        const string MicrosoftAspNetCorePublicKeyToken = "adb9793829ddae60";
        const string MicrosoftEntityFrameworkCorePublicKeyToken = "adb9793829ddae60";

        // BANK HOTFIX 006: sources that are not valid UTF-8 (e.g. Windows-1254) reach the
        // engine with U+FFFD in place of undecodable bytes. Inside comments that loss
        // cannot change any symbol. Loss anywhere outside comments, including
        // ordinary strings, cannot establish the original executable source.
        const char ReplacementChar = (char)0xFFFD;

        static HashSet<string> UnsafeDecodingFiles(JArray filesToken)
        {
            var unsafeFiles = new HashSet<string>(StringComparer.Ordinal);
            if (filesToken == null) return unsafeFiles;
            foreach (var fileObj in filesToken.OfType<JObject>())
            {
                string content = (string)fileObj["content"] ?? "";
                int index = content.IndexOf(ReplacementChar);
                if (index < 0) continue;
                var root = ParseSource(content, NormalizeRelativePath((string)fileObj["path"])).GetRoot();
                for (; index >= 0; index = content.IndexOf(ReplacementChar, index + 1))
                {
                    var trivia = root.FindTrivia(index, false);
                    var kind = trivia.Kind();
                    if (!trivia.Span.Contains(index) ||
                        kind != SyntaxKind.SingleLineCommentTrivia && kind != SyntaxKind.MultiLineCommentTrivia &&
                        kind != SyntaxKind.SingleLineDocumentationCommentTrivia && kind != SyntaxKind.MultiLineDocumentationCommentTrivia)
                    {
                        unsafeFiles.Add(NormalizeRelativePath((string)fileObj["path"]));
                        break;
                    }
                }
            }
            return unsafeFiles;
        }

        static bool ClaimHasUnsafeDecodingLoss(JObject claim, HashSet<string> unsafeFiles)
        {
            if (unsafeFiles.Count == 0) return false;
            var anchors = claim.SelectTokens("$..sourceAnchor.file").Values<string>()
                .Select(NormalizeRelativePath).ToHashSet(StringComparer.Ordinal);
            if (anchors.Overlaps(unsafeFiles)) return true;
            // Syntax claims depend on their own source. Semantic claims additionally
            // depend on the owning project and every reachable source compilation.
            if ((string)claim["candidateType"] == "NODE" || claim["nodeKind"] != null ||
                (string)claim["relationKind"] == "contains") return false;
            if (s_projectCompilation == null) return true; // No proven ownership boundary.
            var projects = ((JArray)s_projectCompilation["projects"]).OfType<JObject>()
                .ToDictionary(project => (string)project["project"], StringComparer.Ordinal);
            var visited = new HashSet<string>(StringComparer.Ordinal);
            Func<string, bool> affected = null;
            affected = id =>
            {
                if (!visited.Add(id)) return false;
                if (!projects.TryGetValue(id, out var project)) return true;
                if (project["files"].Values<string>().Select(NormalizeRelativePath).Any(unsafeFiles.Contains)) return true;
                return project["projectReferences"].Values<string>().Any(affected);
            };
            return affected((string)s_projectCompilation["root"]);
        }

        static string NormalizeRelativePath(string p)
        {
            return (p ?? "").Replace('\\', '/').TrimStart('/');
        }

        const string ReferenceSetUnavailable = "ERR_CSHARP_REFERENCE_SET_UNAVAILABLE";

        static List<MetadataReference> s_references;
        static JObject s_referenceModel;
        static string s_referenceSetFailure;
        static List<MetadataReference> s_packageReferences = new List<MetadataReference>();
        static string s_packageClosureSha256;
        static string s_referenceAuthority;
        static JArray s_packageReferenceInputs;
        static JObject s_projectCompilation;

        // Every analyzer/verifier syntax tree uses the independently reconstructed
        // owning project's parse context, including node and cached-file verification.
        static SyntaxTree ParseSource(string content, string path = "")
        {
            CSharpParseOptions options = CSharpParseOptions.Default;
            if (s_projectCompilation != null)
            {
                var owners = ((JArray)s_projectCompilation["projects"]).OfType<JObject>().Where(project =>
                    ((JArray)project["files"]).Values<string>().Contains(path) ||
                    (project["globalUsings"] as JArray ?? new JArray()).OfType<JObject>().Any(file => (string)file["path"] == path)).ToList();
                if (owners.Count != 1) throw new InvalidOperationException("PARSE_CONTEXT_MEMBERSHIP_UNPROVEN");
                var context = owners[0]["parseOptions"] as JObject;
                var symbols = context?["preprocessorSymbols"] as JArray;
                if (symbols == null || symbols.Any(symbol => symbol.Type != JTokenType.String) ||
                    !LanguageVersionFacts.TryParse((string)context["languageVersion"], out var language))
                    throw new InvalidOperationException("PARSE_CONTEXT_UNPROVEN");
                options = new CSharpParseOptions(language, preprocessorSymbols: symbols.Values<string>());
                if ((string)owners[0]["referenceAuthority"] == "MSBUILD_REFERENCE_PATH")
                    options = SdkRegexGeneration.Options(owners[0]).ParseOptions;
            }
            return CSharpSyntaxTree.ParseText(content, options, path: path);
        }

        static Dictionary<SyntaxTree, CSharpCompilation> s_projectModels = new Dictionary<SyntaxTree, CSharpCompilation>();

        static void ValidatePackageReferenceBytes(JArray references)
        {
            if (references == null) return;
            try
            {
                foreach (JObject reference in references)
                {
                    using (var hash = SHA256.Create())
                    using (var stream = File.OpenRead((string)reference["path"]))
                    {
                        var actual = string.Concat(hash.ComputeHash(stream).Select(b => b.ToString("x2")));
                        if (actual != (string)reference["sha256"]) throw new Exception();
                    }
                }
            }
            catch { throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: PACKAGE_ASSEMBLY_CHANGED"); }
        }

        static List<MetadataReference> ReadPackageReferences(JArray references)
        {
            var result = new List<MetadataReference>();
            if (references == null) return result;
            try
            {
                foreach (JObject reference in references)
                {
                    var bytes = File.ReadAllBytes((string)reference["path"]);
                    string actual;
                    using (var hash = SHA256.Create()) actual = string.Concat(hash.ComputeHash(bytes).Select(b => b.ToString("x2")));
                    if (actual != (string)reference["sha256"]) throw new Exception();
                    result.Add(MetadataReference.CreateFromImage(bytes));
                }
                var probe = CSharpCompilation.Create("TracePackageIdentity", references: result);
                var identities = result.Select(reference => probe.GetAssemblyOrModuleSymbol(reference) as IAssemblySymbol).ToList();
                if (identities.Any(assembly => assembly == null) ||
                    identities.GroupBy(assembly => assembly.Identity.Name, StringComparer.OrdinalIgnoreCase).Any(group => group.Count() > 1)) throw new Exception();
                return result;
            }
            catch { throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: PACKAGE_ASSEMBLY_INVALID"); }
        }

        sealed class ReferenceSetException : Exception
        {
            public ReferenceSetException(string reason) : base(reason) { }
        }

        // Metadata references are immutable; the identical set is built once per
        // process instead of being reloaded from disk for every request.
        static CSharpCompilation BuildCompilation(IEnumerable<SyntaxTree> syntaxTrees)
        {
            var trees = new List<SyntaxTree>(syntaxTrees);
            if (s_projectCompilation != null) return BuildProjectCompilation(trees);
            return CSharpCompilation.Create("TraceCSharpModel",
                trees,
                CompilationReferences(),
                new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        }

        // Dependency source is compiled with its own package versions. A consumer
        // receives a real Roslyn CompilationReference, never flattened source bound
        // against the consumer's (possibly upgraded) NuGet universe.
        static CSharpCompilation BuildProjectCompilation(List<SyntaxTree> trees)
        {
            var inputs = ((JArray)s_projectCompilation["projects"]).OfType<JObject>().ToList();
            var byProject = inputs.ToDictionary(input => (string)input["project"], StringComparer.Ordinal);
            var active = new HashSet<string>(StringComparer.Ordinal);
            var built = new Dictionary<string, CSharpCompilation>(StringComparer.Ordinal);
            var models = new Dictionary<SyntaxTree, CSharpCompilation>();
            Func<string, CSharpCompilation> build = null;
            build = project =>
            {
                if (built.TryGetValue(project, out var existing)) return existing;
                if (!byProject.TryGetValue(project, out var input) || !active.Add(project))
                    throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: PROJECT_GRAPH_INVALID");
                var ownReferences = ReadPackageReferences((JArray)input["references"]);
                var references = ((string)input["referenceAuthority"] == "MSBUILD_REFERENCE_PATH" ? ownReferences : ProjectReferences(ownReferences)).ToList();
                foreach (var dependency in ((JArray)input["projectReferences"]).Values<string>()) references.Add(build(dependency).ToMetadataReference());
                var paths = new HashSet<string>(((JArray)input["files"]).Values<string>(), StringComparer.Ordinal);
                var owned = trees.Where(tree => paths.Contains(tree.FilePath)).ToList();
                var globals = new List<SyntaxTree>();
                foreach (var file in (input["globalUsings"] as JArray ?? new JArray()).OfType<JObject>())
                {
                    var content = (string)file["content"] ?? "";
                    string contentSha256;
                    using (var hash = SHA256.Create()) contentSha256 = string.Concat(hash.ComputeHash(Encoding.UTF8.GetBytes(content)).Select(b => b.ToString("x2")));
                    if (contentSha256 != (string)file["sha256"])
                        throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: GLOBAL_USINGS_HASH_MISMATCH");
                    var tree = ParseSource(content, path: (string)file["path"]);
                    var unit = tree.GetCompilationUnitRoot();
                    if (unit.Members.Count != 0 || unit.Externs.Count != 0 || unit.AttributeLists.Count != 0 ||
                        unit.Usings.Any(item => item.GlobalKeyword.IsKind(SyntaxKind.None)) ||
                        tree.GetDiagnostics().Any(item => item.Severity == DiagnosticSeverity.Error) || unit.ContainsDirectives)
                        throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: GLOBAL_USINGS_SOURCE_UNSUPPORTED");
                    globals.Add(tree);
                }
                var outputKind = OutputKind.DynamicallyLinkedLibrary;
                if ((string)input["referenceAuthority"] == "MSBUILD_REFERENCE_PATH")
                {
                    switch ((string)input["outputKind"])
                    {
                        case "library": break;
                        case "exe": outputKind = OutputKind.ConsoleApplication; break;
                        case "winexe": outputKind = OutputKind.WindowsApplication; break;
                        default: throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: COMPILER_OUTPUT_KIND_UNPROVEN");
                    }
                }
                var compilerOptions = (string)input["referenceAuthority"] == "MSBUILD_REFERENCE_PATH" ? SdkRegexGeneration.Options(input) : null;
                var compilation = CSharpCompilation.Create((string)input["assemblyName"], owned.Concat(globals), references,
                    compilerOptions?.CompilationOptions ?? new CSharpCompilationOptions(outputKind));
                var parseContext = (JObject)input["parseOptions"];
                if (!LanguageVersionFacts.TryParse((string)parseContext["languageVersion"], out var generatedLanguage))
                    throw new InvalidOperationException("PARSE_CONTEXT_UNPROVEN");
                var generatedParse = compilerOptions?.ParseOptions ?? new CSharpParseOptions(generatedLanguage,
                    preprocessorSymbols: ((JArray)parseContext["preprocessorSymbols"]).Values<string>());
                compilation = SdkRegexGeneration.Run(compilation, input["sdkRegexGenerator"] as JObject, generatedParse, out var generatedSources);
                if (!JToken.DeepEquals(generatedSources, input["generatedSources"] as JArray ?? new JArray()))
                    throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: GENERATED_SOURCE_HASH_MISMATCH");
                foreach (var tree in owned)
                {
                    if (models.ContainsKey(tree)) throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: PROJECT_MEMBERSHIP_AMBIGUOUS");
                    models[tree] = compilation;
                }
                active.Remove(project); built[project] = compilation; return compilation;
            };
            var root = build((string)s_projectCompilation["root"]);
            foreach (var input in inputs) build((string)input["project"]);
            if (models.Count != trees.Count) throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: PROJECT_MEMBERSHIP_UNRESOLVED");
            s_projectModels = models;
            return root;
        }

        static SemanticModel GetSemanticModel(CSharpCompilation compilation, SyntaxTree tree)
        {
            if (compilation.ContainsSyntaxTree(tree)) return compilation.GetSemanticModel(tree);
            if (s_projectModels.TryGetValue(tree, out var owner)) return owner.GetSemanticModel(tree);
            throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: PROJECT_MEMBERSHIP_UNRESOLVED");
        }

        static IEnumerable<MetadataReference> CompilationReferences()
        {
            if (s_referenceAuthority == "MSBUILD_REFERENCE_PATH") return s_packageReferences;
            var framework = CoherentReferences();
            if (s_packageClosureSha256 == null) return framework;
            return ProjectReferences(s_packageReferences);
        }

        static IEnumerable<MetadataReference> ProjectReferences(List<MetadataReference> packageReferences)
        {
            var framework = CoherentReferences();
            // Framework ref packs retain authority over facades also shipped in
            // packages. Optional auto-discovered EF metadata has no authority in
            // a project whose package set is explicitly restored.
            int count = (int)s_referenceModel["frameworkReferenceCount"];
            var selected = framework.Take(count).ToList();
            var probe = CSharpCompilation.Create("TraceFrameworkIdentity", references: selected);
            var packageProbe = CSharpCompilation.Create("TracePackageIdentity", references: packageReferences);
            var names = new HashSet<string>(selected.Select(reference =>
                ((IAssemblySymbol)probe.GetAssemblyOrModuleSymbol(reference)).Identity.Name), StringComparer.OrdinalIgnoreCase);
            foreach (var reference in packageReferences)
            {
                var assembly = packageProbe.GetAssemblyOrModuleSymbol(reference) as IAssemblySymbol;
                if (assembly == null) throw new InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: PACKAGE_ASSEMBLY_INVALID");
                if (names.Add(assembly.Identity.Name)) selected.Add(reference);
            }
            return selected;
        }

        // An incoherent or missing compile-time universe is a deterministic failure of
        // every semantic request; nothing is ever bound against a partial set.
        static List<MetadataReference> CoherentReferences()
        {
            if (s_references == null && s_referenceSetFailure == null)
            {
                try { s_references = BuildReferences(out s_referenceModel); }
                catch (ReferenceSetException ex) { s_referenceSetFailure = ex.Message; }
            }
            if (s_referenceSetFailure != null)
                throw new InvalidOperationException(ReferenceSetUnavailable + ": " + s_referenceSetFailure);
            return s_references;
        }

        // BANK HOTFIX-012: Roslyn binds against ONE coherent compile-time universe.
        // The .NET reference pack selected by the toolchain (FACADE_DIR, ref/<tfm>)
        // defines System.Object and the whole BCL; the running process's
        // System.Private.CoreLib is never referenced. The matching ASP.NET Core
        // reference pack is added whole. Assemblies are keyed by simple name and the
        // first, higher-authority source wins, so optional metadata can never shadow
        // a reference-pack assembly. Ordering is ordinal by file name per source.
        static List<MetadataReference> BuildReferences(out JObject model)
        {
            string netCoreDir = Environment.GetEnvironmentVariable("FACADE_DIR");
            if (string.IsNullOrEmpty(netCoreDir) || !File.Exists(Path.Combine(netCoreDir, "System.Runtime.dll")))
                throw new ReferenceSetException("NETCORE_REFERENCE_PACK_MISSING");
            string aspNetCoreDir = Environment.GetEnvironmentVariable("TRACE_ASPNETCORE_METADATA_DIR");
            bool aspNetCore = !string.IsNullOrEmpty(aspNetCoreDir);
            if (aspNetCore && !File.Exists(Path.Combine(aspNetCoreDir, "Microsoft.AspNetCore.Mvc.Core.dll")))
                throw new ReferenceSetException("ASPNETCORE_REFERENCE_PACK_MISSING");

            var byName = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var framework = new List<string>();
            AddAssemblies(byName, framework, Directory.GetFiles(netCoreDir, "*.dll"));
            if (aspNetCore) AddAssemblies(byName, framework, Directory.GetFiles(aspNetCoreDir, "*.dll"));
            var references = new List<MetadataReference>();
            foreach (var path in framework)
            {
                try { references.Add(MetadataReference.CreateFromFile(path)); }
                catch { throw new ReferenceSetException("REFERENCE_ASSEMBLY_UNREADABLE"); }
            }
            model = ValidateFrameworkReferences(references, aspNetCore);

            // Optional semantic metadata keeps its previous meaning: genuine assemblies
            // only, their trust checks decide what they prove.
            var optional = new List<string>();
            string dotnetMetadataDir = Environment.GetEnvironmentVariable("TRACE_DOTNET_METADATA_DIR");
            if (!string.IsNullOrEmpty(dotnetMetadataDir) && Directory.Exists(dotnetMetadataDir))
            {
                AddAssemblies(byName, optional, new[] { "System.ComponentModel.Annotations.dll", "System.Data.Common.dll" }
                    .Select(fileName => Path.Combine(dotnetMetadataDir, fileName)));
            }
            string efCoreMetadataDir = Environment.GetEnvironmentVariable("TRACE_EFCORE_METADATA_DIR");
            if (!string.IsNullOrEmpty(efCoreMetadataDir) && Directory.Exists(efCoreMetadataDir))
            {
                AddAssemblies(byName, optional, new[] { Path.Combine(efCoreMetadataDir, "Microsoft.EntityFrameworkCore.dll") });
            }
            string efCoreRelationalMetadataDir = Environment.GetEnvironmentVariable("TRACE_EFCORE_RELATIONAL_METADATA_DIR") ?? efCoreMetadataDir;
            if (!string.IsNullOrEmpty(efCoreRelationalMetadataDir) && Directory.Exists(efCoreRelationalMetadataDir))
            {
                AddAssemblies(byName, optional, new[] { Path.Combine(efCoreRelationalMetadataDir, "Microsoft.EntityFrameworkCore.Relational.dll") });
            }
            foreach (var path in optional)
            {
                try { references.Add(MetadataReference.CreateFromFile(path)); } catch { }
            }
            model["optionalReferenceCount"] = references.Count - (int)model["frameworkReferenceCount"];
            return references;
        }

        static void AddAssemblies(HashSet<string> byName, List<string> target, IEnumerable<string> paths)
        {
            foreach (var path in paths.Where(File.Exists).Select(Path.GetFullPath)
                .OrderBy(p => Path.GetFileName(p), StringComparer.Ordinal))
            {
                if (byName.Add(Path.GetFileNameWithoutExtension(path))) target.Add(path);
            }
        }

        static bool IsReferenceAssembly(IAssemblySymbol assembly)
        {
            return assembly != null && assembly.GetAttributes().Any(attribute =>
                attribute.AttributeClass?.ToDisplayString() == "System.Runtime.CompilerServices.ReferenceAssemblyAttribute");
        }

        // The framework set must bind without error, System.Object must come from the
        // System.Runtime reference assembly, no runtime CoreLib or duplicate identity
        // may be present and, when ASP.NET Core is supplied, its attribute types must
        // derive from this same System.Attribute (the CS0518/CS0616 defect class).
        static JObject ValidateFrameworkReferences(List<MetadataReference> references, bool aspNetCore)
        {
            var probe = CSharpCompilation.Create("TraceReferenceProbe", null, references,
                new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
            var errors = probe.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error)
                .Select(d => d.Id).Distinct().OrderBy(id => id, StringComparer.Ordinal).ToList();
            if (errors.Count > 0) throw new ReferenceSetException("REFERENCE_DIAGNOSTICS_" + string.Join("_", errors));
            var assemblies = references.Select(reference => probe.GetAssemblyOrModuleSymbol(reference) as IAssemblySymbol).ToList();
            if (assemblies.Any(assembly => assembly == null)) throw new ReferenceSetException("REFERENCE_ASSEMBLY_UNREADABLE");
            if (assemblies.Any(assembly => assembly.Identity.Name == "System.Private.CoreLib"))
                throw new ReferenceSetException("RUNTIME_CORELIB_REFERENCED");
            if (assemblies.GroupBy(assembly => assembly.Identity.Name, StringComparer.OrdinalIgnoreCase).Any(group => group.Count() > 1))
                throw new ReferenceSetException("DUPLICATE_ASSEMBLY_IDENTITY");
            var objectType = probe.GetSpecialType(SpecialType.System_Object);
            if (objectType == null || objectType.TypeKind == TypeKind.Error) throw new ReferenceSetException("CORLIB_UNRESOLVED");
            if (objectType.ContainingAssembly.Identity.Name != "System.Runtime" || !IsReferenceAssembly(objectType.ContainingAssembly))
                throw new ReferenceSetException("CORLIB_NOT_REFERENCE_ASSEMBLY");
            if (aspNetCore)
            {
                var attributeType = probe.GetTypeByMetadataName("System.Attribute");
                var routeType = probe.GetTypeByMetadataName("Microsoft.AspNetCore.Mvc.RouteAttribute");
                bool derives = false;
                for (var current = routeType?.BaseType; current != null; current = current.BaseType)
                {
                    if (SymbolEqualityComparer.Default.Equals(current, attributeType)) { derives = true; break; }
                }
                if (attributeType == null || routeType == null || !derives || !IsReferenceAssembly(routeType.ContainingAssembly))
                    throw new ReferenceSetException("ASPNETCORE_REFERENCE_PACK_INCOHERENT");
            }
            var identities = new JArray(assemblies.Select(assembly => assembly.Identity.Name + "/" + assembly.Identity.Version)
                .OrderBy(identity => identity, StringComparer.Ordinal));
            return new JObject
            {
                ["status"] = "COHERENT",
                ["corlibAssembly"] = objectType.ContainingAssembly.Identity.Name + "/" + objectType.ContainingAssembly.Identity.Version,
                ["corlibIsReferenceAssembly"] = true,
                ["aspNetCoreReferencePack"] = aspNetCore,
                ["frameworkReferenceCount"] = assemblies.Count,
                ["frameworkReferences"] = identities
            };
        }

        // Privacy-safe description of the compile-time universe (identities only, no
        // paths) and, for supplied sources, the error diagnostic ids Roslyn reports.
        static JObject ReferenceModel(JArray filesToken, JArray ownedFiles = null, JArray probeTypes = null)
        {
            CoherentReferences();
            var result = (JObject)s_referenceModel.DeepClone();
            if (filesToken != null)
            {
                var trees = filesToken.OfType<JObject>().Select(file => ParseSource((string)file["content"] ?? "",
                    path: NormalizeRelativePath((string)file["path"]))).ToList();
                var counts = new JObject();
                var compilation = BuildCompilation(trees);
                var owned = ownedFiles == null ? null : new HashSet<string>(ownedFiles.Values<string>(), StringComparer.Ordinal);
                foreach (var group in compilation.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error &&
                    (owned == null || !d.Location.IsInSource || owned.Contains(d.Location.SourceTree.FilePath)))
                    .GroupBy(d => d.Id).OrderBy(group => group.Key, StringComparer.Ordinal))
                {
                    counts[group.Key] = group.Count();
                }
                result["sourceErrorDiagnostics"] = counts;
                result["unsafeDecodingFiles"] = new JArray(UnsafeDecodingFiles(filesToken).OrderBy(path => path, StringComparer.Ordinal));
                int invocations = 0, unresolved = 0;
                foreach (var tree in trees.Where(tree => owned == null || owned.Contains(tree.FilePath)))
                {
                    var semantic = GetSemanticModel(compilation, tree);
                    foreach (var invocation in tree.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>())
                    {
                        invocations++;
                        if (!(semantic.GetSymbolInfo(invocation).Symbol is IMethodSymbol)) unresolved++;
                    }
                }
                result["invocationCount"] = invocations;
                result["unresolvedInvocationCount"] = unresolved;
                if (probeTypes != null)
                {
                    var identities = new JObject();
                    foreach (var name in probeTypes.Values<string>())
                    {
                        var symbol = compilation.GetTypeByMetadataName(name);
                        identities[name] = symbol == null ? null : symbol.ContainingAssembly.Identity.ToString();
                    }
                    result["probeTypes"] = identities;
                }
            }
            return result;
        }

        static string PublicKeyToken(IAssemblySymbol assembly)
        {
            if (assembly == null || assembly.Identity.PublicKeyToken.IsDefaultOrEmpty) return "";
            return string.Concat(assembly.Identity.PublicKeyToken.Select(b => b.ToString("x2")));
        }

        static bool IsTrustedAspNetCoreType(INamedTypeSymbol symbol, string expectedName)
        {
            if (symbol == null || symbol.Name != expectedName) return false;
            if (symbol.ContainingNamespace == null || symbol.ContainingNamespace.ToDisplayString() != "Microsoft.AspNetCore.Mvc") return false;
            if (symbol.DeclaringSyntaxReferences.Length != 0 || symbol.Locations.Any(location => location.IsInSource)) return false;

            string expectedAssembly = expectedName == "Controller"
                ? "Microsoft.AspNetCore.Mvc.ViewFeatures"
                : "Microsoft.AspNetCore.Mvc.Core";
            return symbol.ContainingAssembly != null
                && symbol.ContainingAssembly.Identity.Name == expectedAssembly
                && PublicKeyToken(symbol.ContainingAssembly) == MicrosoftAspNetCorePublicKeyToken;
        }

        static bool IsTrustedHttpMethodAttribute(INamedTypeSymbol symbol)
        {
            if (symbol == null) return false;
            string[] names = { "HttpGetAttribute", "HttpPostAttribute", "HttpPutAttribute", "HttpDeleteAttribute", "HttpPatchAttribute" };
            return names.Contains(symbol.Name) && IsTrustedAspNetCoreType(symbol, symbol.Name);
        }

        static bool IsTrustedTableAttribute(INamedTypeSymbol symbol)
        {
            return symbol != null && symbol.Name == "TableAttribute" &&
                symbol.ContainingNamespace?.ToDisplayString() == "System.ComponentModel.DataAnnotations.Schema" &&
                symbol.DeclaringSyntaxReferences.Length == 0 && !symbol.Locations.Any(location => location.IsInSource) &&
                symbol.ContainingAssembly?.Identity.Name == "System.ComponentModel.Annotations" &&
                PublicKeyToken(symbol.ContainingAssembly) == "b03f5f7f11d50a3a";
        }

        static bool IsTrustedCommandTextProperty(IPropertySymbol property)
        {
            return property != null && property.Name == "CommandText" &&
                property.ContainingType?.ToDisplayString() == "System.Data.Common.DbCommand" &&
                property.DeclaringSyntaxReferences.Length == 0 && !property.Locations.Any(location => location.IsInSource) &&
                property.ContainingAssembly?.Identity.Name == "System.Data.Common" &&
                PublicKeyToken(property.ContainingAssembly) == "b03f5f7f11d50a3a";
        }

        static bool IsTrustedEfCoreAssembly(IAssemblySymbol assembly)
        {
            return assembly != null && assembly.Identity.Name.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) &&
                PublicKeyToken(assembly) == MicrosoftEntityFrameworkCorePublicKeyToken;
        }

        static bool IsTrustedEfCoreType(INamedTypeSymbol type, string fullName)
        {
            return type != null && type.ToDisplayString() == fullName && type.DeclaringSyntaxReferences.Length == 0 &&
                !type.Locations.Any(location => location.IsInSource) && IsTrustedEfCoreAssembly(type.ContainingAssembly);
        }

        static bool IsTrustedDbSetType(ITypeSymbol type, out INamedTypeSymbol entityType)
        {
            entityType = null;
            var named = type as INamedTypeSymbol;
            if (named == null || named.OriginalDefinition.ToDisplayString() != "Microsoft.EntityFrameworkCore.DbSet<T>" ||
                !IsTrustedEfCoreType(named.OriginalDefinition, "Microsoft.EntityFrameworkCore.DbSet<T>") || named.TypeArguments.Length != 1) return false;
            entityType = named.TypeArguments[0] as INamedTypeSymbol;
            return entityType != null && entityType.TypeKind != TypeKind.Error;
        }

        static bool IsTrustedEfSetMethod(IMethodSymbol method, out INamedTypeSymbol entityType)
        {
            entityType = null;
            if (method == null || method.Name != "Set" || method.TypeArguments.Length != 1 || method.ContainingType == null ||
                method.ContainingType.ToDisplayString() != "Microsoft.EntityFrameworkCore.DbContext" ||
                method.DeclaringSyntaxReferences.Length != 0 || method.Locations.Any(location => location.IsInSource) ||
                !IsTrustedEfCoreAssembly(method.ContainingAssembly)) return false;
            entityType = method.TypeArguments[0] as INamedTypeSymbol;
            return entityType != null && entityType.TypeKind != TypeKind.Error;
        }

        static bool IsTrustedEfToTableMethod(IMethodSymbol method, out INamedTypeSymbol entityType)
        {
            entityType = null;
            if (method == null || method.Name != "ToTable" || method.ContainingType == null ||
                method.DeclaringSyntaxReferences.Length != 0 || method.Locations.Any(location => location.IsInSource) ||
                !IsTrustedEfCoreAssembly(method.ContainingAssembly)) return false;

            // The relational API is an extension method in most EF Core
            // versions.  Accept only the exact generic EntityTypeBuilder<T>
            // receiver, whether Roslyn exposes it as a reduced extension or an
            // instance member; do not use a simple-name match.
            var original = method.ReducedFrom ?? method;
            if (method.TypeArguments.Length == 1)
            {
                entityType = method.TypeArguments[0] as INamedTypeSymbol;
            }
            if (entityType == null && original.TypeArguments.Length == 1)
            {
                entityType = original.TypeArguments[0] as INamedTypeSymbol;
            }
            if (entityType == null && method.ContainingType.TypeArguments.Length == 1 &&
                method.ContainingType.ToDisplayString().StartsWith("Microsoft.EntityFrameworkCore.Metadata.Builders.EntityTypeBuilder<", StringComparison.Ordinal))
            {
                entityType = method.ContainingType.TypeArguments[0] as INamedTypeSymbol;
            }
            if (original.Parameters.Length == 0) return false;
            var receiver = original.Parameters[0].Type as INamedTypeSymbol;
            var receiverDefinition = receiver?.OriginalDefinition;
            if (receiverDefinition == null || receiverDefinition.Name != "EntityTypeBuilder" || receiverDefinition.Arity != 1 ||
                receiverDefinition.ContainingNamespace?.ToDisplayString() != "Microsoft.EntityFrameworkCore.Metadata.Builders" ||
                !IsTrustedEfCoreAssembly(receiverDefinition.ContainingAssembly))
            {
                return false;
            }
            if (entityType == null && receiver.TypeArguments.Length == 1)
            {
                entityType = receiver.TypeArguments[0] as INamedTypeSymbol;
            }
            return entityType != null && entityType.TypeKind != TypeKind.Error;
        }

        static bool TryGetConstantString(SemanticModel model, ArgumentSyntax argument, out string value)
        {
            value = null;
            if (argument == null) return false;
            var constant = model.GetConstantValue(argument.Expression);
            if (!constant.HasValue || !(constant.Value is string) || string.IsNullOrWhiteSpace((string)constant.Value) ||
                ((string)constant.Value).Length > 128 || ((string)constant.Value).Any(char.IsControl)) return false;
            value = (string)constant.Value;
            return true;
        }

        static bool TryParseSingleStaticSqlTable(string sql, out string tableName, out string schema)
        {
            tableName = null;
            schema = null;
            if (string.IsNullOrWhiteSpace(sql) || sql.Length > 65536 || sql.Contains("--") || sql.Contains("/*") || sql.Contains("*/")) return false;
            if (Regex.IsMatch(sql, @"\bJOIN\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)) return false;
            var matches = Regex.Matches(sql,
                @"\bFROM\s+(?<id>(?:\[[A-Za-z_][A-Za-z0-9_]*\]|[A-Za-z_][A-Za-z0-9_]*)(?:\.(?:\[[A-Za-z_][A-Za-z0-9_]*\]|[A-Za-z_][A-Za-z0-9_]*))?)",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            if (matches.Count != 1) return false;
            if (sql.Count(character => character == ';') > 1 ||
                (sql.Contains(";") && !Regex.IsMatch(sql, @";\s*$", RegexOptions.CultureInvariant))) return false;
            string identifier = matches[0].Groups["id"].Value.Replace("[", "").Replace("]", "");
            var parts = identifier.Split('.');
            if (parts.Length == 1) tableName = parts[0];
            else if (parts.Length == 2) { schema = parts[0]; tableName = parts[1]; }
            else return false;
            return true;
        }

        static bool TryGetTableMapping(INamedTypeSymbol type, out string tableName, out string schema,
            out AttributeData tableAttribute)
        {
            tableName = null;
            schema = null;
            tableAttribute = null;
            if (type == null) return false;
            var mappings = type.GetAttributes().Where(attribute => IsTrustedTableAttribute(attribute.AttributeClass)).ToList();
            if (mappings.Count != 1) return false;
            var attribute = mappings[0];
            if (attribute.ConstructorArguments.Length != 1 ||
                attribute.ConstructorArguments[0].Kind != TypedConstantKind.Primitive ||
                !(attribute.ConstructorArguments[0].Value is string)) return false;
            string name = (string)attribute.ConstructorArguments[0].Value;
            if (string.IsNullOrWhiteSpace(name) || name.Length > 128 || name.Any(char.IsControl)) return false;
            string mappedSchema = null;
            foreach (var argument in attribute.NamedArguments)
            {
                if (argument.Key != "Schema" || argument.Value.Kind != TypedConstantKind.Primitive ||
                    !(argument.Value.Value is string)) return false;
                mappedSchema = (string)argument.Value.Value;
            }
            if (mappedSchema != null && (string.IsNullOrWhiteSpace(mappedSchema) || mappedSchema.Length > 128 || mappedSchema.Any(char.IsControl))) return false;
            if (attribute.ApplicationSyntaxReference == null) return false;
            tableName = name;
            schema = mappedSchema;
            tableAttribute = attribute;
            return true;
        }

        /// <summary>
        /// Independently proves whether a named type symbol is a legitimate ASP.NET Core controller.
        /// Mirrors ASP.NET Core controller discovery conservatively: the type must be a public,
        /// top-level, non-abstract, non-generic class, must not carry a trusted [NonController]
        /// marker in its hierarchy, and must either inherit trusted ControllerBase/Controller
        /// or carry a trusted [Controller] marker. A class-name suffix is deliberately not
        /// sufficient TRACE evidence even though ASP.NET Core may use it as discovery convention.
        /// [ApiController] and [Route] describe controller behavior/routing but do not by
        /// themselves make an otherwise ordinary class a controller.
        /// This is the same check used in Analyze and must be applied consistently in
        /// VerifyNode(endpoint) and VerifyRelation(routes_to) to prevent non-controller classes
        /// with genuine HTTP method attributes from producing false CONFIRMED evidence.
        /// </summary>
        static bool IsProvenController(INamedTypeSymbol namedType)
        {
            if (namedType == null) return false;

            if (namedType.TypeKind != TypeKind.Class ||
                namedType.DeclaredAccessibility != Microsoft.CodeAnalysis.Accessibility.Public ||
                namedType.IsAbstract ||
                namedType.Arity != 0 ||
                namedType.ContainingType != null)
            {
                return false;
            }

            for (var current = namedType; current != null; current = current.BaseType)
            {
                foreach (var att in current.GetAttributes())
                {
                    if (IsTrustedAspNetCoreType(att.AttributeClass, "NonControllerAttribute"))
                    {
                        return false;
                    }
                }
            }

            for (var current = namedType; current != null; current = current.BaseType)
            {
                if (IsTrustedAspNetCoreType(current, "ControllerBase") ||
                    IsTrustedAspNetCoreType(current, "Controller"))
                {
                    return true;
                }
                foreach (var att in current.GetAttributes())
                {
                    if (IsTrustedAspNetCoreType(att.AttributeClass, "ControllerAttribute"))
                    {
                        return true;
                    }
                }
            }

            return false;
        }

        /// <summary>
        /// Independently proves whether a method symbol is an eligible ASP.NET Core action method.
        /// Mirrors ASP.NET Core action discovery conservatively: the method must be an ordinary,
        /// public, non-static, non-abstract, non-generic method, and must not carry a trusted
        /// [NonAction] attribute (directly or inherited through its override hierarchy).
        /// A source-defined fake NonActionAttribute does not gain framework authority.
        /// This check is shared across Analyze, VerifyNode(endpoint), and VerifyRelation(routes_to)
        /// to ensure that methods excluded from action routing cannot produce false CONFIRMED evidence.
        /// </summary>
        static bool IsProvenActionMethod(IMethodSymbol methodSym)
        {
            if (methodSym == null) return false;

            if (methodSym.MethodKind != MethodKind.Ordinary ||
                methodSym.DeclaredAccessibility != Microsoft.CodeAnalysis.Accessibility.Public ||
                methodSym.IsStatic ||
                methodSym.IsAbstract ||
                methodSym.IsGenericMethod)
            {
                return false;
            }

            for (var current = methodSym; current != null; current = current.OverriddenMethod)
            {
                foreach (var att in current.GetAttributes())
                {
                    if (IsTrustedAspNetCoreType(att.AttributeClass, "NonActionAttribute"))
                    {
                        return false;
                    }
                }
            }

            return true;
        }

        // BANK HOTFIX-015: endpoint route authority, shared by Analyze, VerifyNode(endpoint)
        // and VerifyRelation(routes_to). An action either has exactly one proven attribute
        // route selector (Route != null), or every trusted Http*/[Route] attribute on it is an
        // unresolved selector with a reason. An unresolved selector is never a route claim:
        // conventional routing is not modeled, and "/" is never assumed for it.
        sealed class EndpointSelector
        {
            public string HttpMethod; // GET/POST/PUT/DELETE/PATCH; "*" for a verb-less [Route] when unresolved
            public string Route;      // proven full route, or null
            public string ReasonCode; // set when Route == null
            public Location Anchor;   // the attribute declaring the selector
        }

        const string EndpointConventionalRouteUnsupported = "ENDPOINT_CONVENTIONAL_ROUTE_UNSUPPORTED";
        const string EndpointRouteTemplateUnsupported = "ENDPOINT_ROUTE_TEMPLATE_UNSUPPORTED";
        const string EndpointMultipleRouteSelectorsUnsupported = "ENDPOINT_MULTIPLE_ROUTE_SELECTORS_UNSUPPORTED";

        // Roslyn distinguishes a parameterless attribute from an explicit constructor
        // argument, including "". ASP.NET rejects explicit null; it is unsupported here.
        static bool HasRouteTemplateArgument(AttributeData att)
        {
            return att != null && att.ConstructorArguments.Length > 0;
        }

        static string ExplicitRouteTemplate(AttributeData att)
        {
            if (att == null || att.ConstructorArguments.Length == 0) return null;
            return att.ConstructorArguments[0].Value as string;
        }

        static bool IsUnsupportedRouteTemplate(string template)
        {
            return template != null && (template.StartsWith("~", StringComparison.Ordinal) ||
                template.IndexOf('[') >= 0 || template.IndexOf(']') >= 0);
        }

        // Declared controller template, or a reason when TRACE cannot prove it. ASP.NET Core
        // applies an inherited base-class [Route] to a derived controller; TRACE does not model
        // that, so an inherited template is unresolved rather than ignored.
        static string ControllerRouteTemplate(INamedTypeSymbol controller, out string template)
        {
            template = null;
            var declared = controller.GetAttributes().Where(att => IsTrustedAspNetCoreType(att.AttributeClass, "RouteAttribute")).ToList();
            if (declared.Count > 1) return EndpointMultipleRouteSelectorsUnsupported;
            if (declared.Count == 1)
            {
                string value = ExplicitRouteTemplate(declared[0]);
                if (value == null) return EndpointRouteTemplateUnsupported;
                string nameWithoutController = controller.Name.EndsWith("Controller")
                    ? controller.Name.Substring(0, controller.Name.Length - "Controller".Length)
                    : controller.Name;
                template = value.Replace("[controller]", nameWithoutController.ToLowerInvariant());
                return IsUnsupportedRouteTemplate(template) ? EndpointRouteTemplateUnsupported : null;
            }
            for (var current = controller.BaseType; current != null; current = current.BaseType)
            {
                // An unresolved base type may carry a template TRACE cannot see.
                if (current.TypeKind == TypeKind.Error ||
                    current.GetAttributes().Any(att => IsTrustedAspNetCoreType(att.AttributeClass, "RouteAttribute")))
                {
                    return EndpointRouteTemplateUnsupported;
                }
            }
            return null;
        }

        static List<EndpointSelector> ResolveEndpointSelectors(INamedTypeSymbol controller, IMethodSymbol action, Location fallbackAnchor)
        {
            var http = new List<AttributeData>();
            var routes = new List<AttributeData>();
            foreach (var att in action.GetAttributes())
            {
                if (IsTrustedHttpMethodAttribute(att.AttributeClass)) http.Add(att);
                else if (IsTrustedAspNetCoreType(att.AttributeClass, "RouteAttribute")) routes.Add(att);
            }
            var selectors = new List<EndpointSelector>();
            if (http.Count == 0 && routes.Count == 0) return selectors;

            Func<AttributeData, string> verb = att => att.AttributeClass.Name.Substring(4, att.AttributeClass.Name.Length - 13).ToUpperInvariant();
            Func<AttributeData, Location> anchor = att => att.ApplicationSyntaxReference?.GetSyntax()?.GetLocation() ?? fallbackAnchor;
            Func<string, List<EndpointSelector>> unresolved = reason =>
            {
                foreach (var att in http) selectors.Add(new EndpointSelector { HttpMethod = verb(att), ReasonCode = reason, Anchor = anchor(att) });
                foreach (var att in routes) selectors.Add(new EndpointSelector { HttpMethod = "*", ReasonCode = reason, Anchor = anchor(att) });
                return selectors;
            };

            // Several selectors on one action are several ASP.NET endpoints (or a startup
            // error); choosing one of them by attribute order is never authority.
            var methodAttribute = http.Count == 1 ? http[0] : null;
            var routeAttribute = routes.Count == 1 ? routes[0] : null;
            if (http.Count > 1 || routes.Count > 1 ||
                (methodAttribute != null && routeAttribute != null && ExplicitRouteTemplate(methodAttribute) != null))
            {
                return unresolved(EndpointMultipleRouteSelectorsUnsupported);
            }

            // A separate [Route] cannot rescue an invalid Http* constructor argument.
            if (HasRouteTemplateArgument(methodAttribute) && ExplicitRouteTemplate(methodAttribute) == null)
                return unresolved(EndpointRouteTemplateUnsupported);

            string actionTemplate = ExplicitRouteTemplate(routeAttribute ?? methodAttribute);
            if (actionTemplate == null && (routeAttribute != null || HasRouteTemplateArgument(methodAttribute)))
                return unresolved(EndpointRouteTemplateUnsupported);

            string controllerTemplate;
            string controllerReason = ControllerRouteTemplate(controller, out controllerTemplate);
            if (controllerReason != null) return unresolved(controllerReason);

            // Trusted Http* without any template and no proven controller template is
            // conventionally routed: the route is not a source fact.
            if (actionTemplate == null && controllerTemplate == null) return unresolved(EndpointConventionalRouteUnsupported);

            // "/" and "~/" templates override the controller template; only the plain "/x"
            // form without a controller template is modeled.
            if (IsUnsupportedRouteTemplate(actionTemplate) ||
                (actionTemplate != null && actionTemplate.StartsWith("/", StringComparison.Ordinal) &&
                 controllerTemplate != null && controllerTemplate.Length > 0))
            {
                return unresolved(EndpointRouteTemplateUnsupported);
            }

            string fullRoute = "/";
            if (controllerTemplate != null && controllerTemplate.Length > 0) fullRoute += controllerTemplate.Trim('/');
            if (actionTemplate != null && actionTemplate.Length > 0)
            {
                if (fullRoute.Length > 1) fullRoute += "/";
                fullRoute += actionTemplate.Trim('/');
            }
            if (fullRoute.Length > 1 && fullRoute.EndsWith("/")) fullRoute = fullRoute.TrimEnd('/');

            selectors.Add(new EndpointSelector
            {
                HttpMethod = methodAttribute != null ? verb(methodAttribute) : "GET",
                Route = fullRoute,
                Anchor = anchor(methodAttribute ?? routeAttribute)
            });
            return selectors;
        }

        // One endpoint candidateKey = one exact proven selector attribute declaration.
        static string EndpointCandidateKey(string file, string httpMethod, string route, int line, int column)
        {
            return SanitizeKey("endpoint:" + file + ":" + httpMethod + ":" + route + ":" + line + ":" + column);
        }

        static string SanitizeKey(string key)
        {
            var sb = new StringBuilder();
            for (int index = 0; index < key.Length; index++)
            {
                char c = key[index];
                if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                    c == '.' || c == '_' || c == ':' || c == '/' || c == '#' || c == '-')
                {
                    sb.Append(c);
                }
                else
                {
                    int codePoint = char.IsHighSurrogate(c) && index + 1 < key.Length && char.IsLowSurrogate(key[index + 1])
                        ? char.ConvertToUtf32(c, key[++index])
                        : c;
                    sb.Append('_');
                    sb.Append(codePoint.ToString("x"));
                    sb.Append('_');
                }
            }
            string sanitized = sb.ToString();
            if (sanitized.Length == 0 || !((sanitized[0] >= 'a' && sanitized[0] <= 'z') ||
                (sanitized[0] >= 'A' && sanitized[0] <= 'Z') || (sanitized[0] >= '0' && sanitized[0] <= '9')))
            {
                sanitized = "k_" + sanitized;
            }
            if (sanitized.Length > 256)
            {
                byte[] digest;
                using (var sha = SHA256.Create()) digest = sha.ComputeHash(Encoding.UTF8.GetBytes(sanitized));
                string hash = string.Concat(digest.Select(b => b.ToString("x2"))).Substring(0, 32);
                sanitized = sanitized.Substring(0, 220) + ":" + hash;
            }
            return sanitized;
        }

        static bool IsTrustedDiRegistrationMethod(IMethodSymbol method)
        {
            var authority = method?.ReducedFrom ?? method;
            if (authority == null || !new[] { "AddScoped", "AddTransient", "AddSingleton" }.Contains(authority.Name)) return false;
            if (authority.DeclaringSyntaxReferences.Length != 0 || authority.Locations.Any(location => location.IsInSource)) return false;
            if (authority.ContainingNamespace?.ToDisplayString() != "Microsoft.Extensions.DependencyInjection") return false;
            string assembly = authority.ContainingAssembly?.Identity.Name ?? "";
            return (assembly == "Microsoft.Extensions.DependencyInjection.Abstractions" || assembly == "Microsoft.Extensions.DependencyInjection") &&
                PublicKeyToken(authority.ContainingAssembly) == "adb9793829ddae60";
        }

        static bool IsConcreteImplementation(INamedTypeSymbol type)
        {
            return type != null && (type.TypeKind == TypeKind.Class || type.TypeKind == TypeKind.Struct) && !type.IsAbstract;
        }

        static IEnumerable<INamedTypeSymbol> SourceConcreteTypes(CSharpCompilation comp, IEnumerable<SyntaxTree> trees)
        {
            foreach (var tree in trees)
            {
                var model = GetSemanticModel(comp, tree);
                foreach (var decl in tree.GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>())
                {
                    var type = model.GetDeclaredSymbol(decl);
                    if (IsConcreteImplementation(type)) yield return type;
                }
            }
        }

        // BANK HOTFIX-014: a call-site-constructed generic method (Find<string> of
        // Find<T>) is not its own definition. Roslyn's implicit-implementation
        // matching re-constructs such a symbol and throws InvalidOperationException,
        // and no frozen proof mode covers generic method dispatch. A generic method
        // definition and a non-generic method of a generic interface do not match.
        static bool IsCallSiteConstructedGenericMethod(IMethodSymbol method)
        {
            return method != null && method.IsGenericMethod &&
                !SymbolEqualityComparer.Default.Equals(method.ConstructedFrom, method);
        }

        static IMethodSymbol ImplementationFor(INamedTypeSymbol concreteType, IMethodSymbol interfaceMethod)
        {
            if (concreteType == null || interfaceMethod == null || interfaceMethod.ContainingType?.TypeKind != TypeKind.Interface) return null;
            // Defense in depth: never hand the unsupported shape to Roslyn's lookup.
            if (IsCallSiteConstructedGenericMethod(interfaceMethod)) return null;
            if (s_projectCompilation != null)
            {
                var declared = OwnedSourceMethod(interfaceMethod);
                if (declared == null) return null;
                // Roslyn's lookup must receive the interface member from the
                // concrete project's own reference view. Match exact source
                // declaration and closed type arguments before invoking it.
                foreach (var iface in concreteType.AllInterfaces)
                {
                    if (!SymbolEqualityComparer.Default.Equals(SourceDiTarget(iface), declared.ContainingType)) continue;
                    var matches = iface.GetMembers().OfType<IMethodSymbol>().Where(member =>
                        SymbolEqualityComparer.Default.Equals(OwnedSourceMethod(member), declared)).ToList();
                    if (matches.Count != 1) return null;
                    var implementation = concreteType.FindImplementationForInterfaceMember(matches[0]) as IMethodSymbol;
                    if (implementation != null) return OwnedSourceMethod(implementation);
                }
            }
            var direct = concreteType.FindImplementationForInterfaceMember(interfaceMethod) as IMethodSymbol;
            if (direct != null) return direct;

            // Exact closed-generic subset: Repository<T> : IRepository<T> for a closed
            // IRepository<Account>. Reordered, partially open or otherwise non-identity
            // substitutions deliberately remain unresolved.
            if (!concreteType.IsGenericType || concreteType.TypeParameters.Length == 0 ||
                !interfaceMethod.ContainingType.IsGenericType ||
                interfaceMethod.ContainingType.TypeArguments.Any(argument => argument.TypeKind == TypeKind.TypeParameter) ||
                concreteType.TypeParameters.Length != interfaceMethod.ContainingType.TypeArguments.Length) return null;
            foreach (var iface in concreteType.AllInterfaces)
            {
                if (!SymbolEqualityComparer.Default.Equals(iface.OriginalDefinition, interfaceMethod.ContainingType.OriginalDefinition) ||
                    iface.TypeArguments.Length != concreteType.TypeParameters.Length) continue;
                bool identity = true;
                for (int index = 0; index < iface.TypeArguments.Length; index++)
                {
                    if (!SymbolEqualityComparer.Default.Equals(iface.TypeArguments[index], concreteType.TypeParameters[index])) { identity = false; break; }
                }
                if (!identity) continue;
                var constructed = concreteType.Construct(interfaceMethod.ContainingType.TypeArguments.ToArray());
                return constructed.FindImplementationForInterfaceMember(interfaceMethod) as IMethodSymbol;
            }
            return null;
        }

        // Reference (whole-solution scan) semantics of HOTFIX-011. Production lookups use
        // DispatchIndex; these remain only as the self-check oracle for the index.
        static List<IMethodSymbol> ReferenceConcreteImplementations(CSharpCompilation comp, IEnumerable<SyntaxTree> trees, IMethodSymbol interfaceMethod)
        {
            var implementations = new List<IMethodSymbol>();
            foreach (var type in SourceConcreteTypes(comp, trees))
            {
                var implementation = ImplementationFor(type, interfaceMethod);
                if (implementation == null || implementation.DeclaringSyntaxReferences.Length == 0) continue;
                if (!implementations.Any(existing => SymbolEqualityComparer.Default.Equals(existing, implementation))) implementations.Add(implementation);
            }
            return implementations;
        }

        static bool IsConstructorInjectedReceiver(CSharpCompilation compilation, SemanticModel model, InvocationExpressionSyntax invocation, ITypeSymbol interfaceType)
        {
            return IsConstructorInjectedReceiver(compilation, model, invocation, interfaceType, null);
        }

        // `assignedOnlyFromConstructor` lets DispatchIndex memoize the per-member
        // assignment scan; it receives exactly the arguments of the uncached scan.
        static bool IsConstructorInjectedReceiver(CSharpCompilation compilation, SemanticModel model, InvocationExpressionSyntax invocation,
            ITypeSymbol interfaceType, Func<ISymbol, ITypeSymbol, bool> assignedOnlyFromConstructor)
        {
            var access = invocation.Expression as MemberAccessExpressionSyntax;
            if (access == null) return false;
            var receiver = model.GetSymbolInfo(access.Expression).Symbol;
            if (receiver is IParameterSymbol directParameter)
            {
                return directParameter.ContainingSymbol is IMethodSymbol constructor && constructor.MethodKind == MethodKind.Constructor &&
                    SymbolEqualityComparer.Default.Equals(directParameter.Type, interfaceType);
            }
            if (!(receiver is IFieldSymbol) && !(receiver is IPropertySymbol)) return false;
            var receiverType = receiver is IFieldSymbol field ? field.Type : ((IPropertySymbol)receiver).Type;
            if (!SymbolEqualityComparer.Default.Equals(receiverType, interfaceType)) return false;
            return assignedOnlyFromConstructor != null
                ? assignedOnlyFromConstructor(receiver, interfaceType)
                : IsReceiverAssignedOnlyFromConstructorParameter(compilation, receiver, interfaceType);
        }

        static bool IsReceiverAssignedOnlyFromConstructorParameter(CSharpCompilation compilation, ISymbol receiver, ITypeSymbol interfaceType)
        {
            var containingType = receiver.ContainingType;
            if (containingType == null) return false;

            int writes = 0;
            int constructorParameterWrites = 0;
            foreach (var typeRef in containingType.DeclaringSyntaxReferences)
            {
                var typeSyntax = typeRef.GetSyntax() as TypeDeclarationSyntax;
                if (typeSyntax == null) continue;
                var declarationModel = GetSemanticModel(compilation, typeSyntax.SyntaxTree);
                foreach (var assignment in typeSyntax.DescendantNodes().OfType<AssignmentExpressionSyntax>())
                {
                    if (!SymbolEqualityComparer.Default.Equals(declarationModel.GetSymbolInfo(assignment.Left).Symbol, receiver)) continue;
                    writes++;
                    var parameter = declarationModel.GetSymbolInfo(assignment.Right).Symbol as IParameterSymbol;
                    var constructor = parameter?.ContainingSymbol as IMethodSymbol;
                    if (parameter != null && constructor?.MethodKind == MethodKind.Constructor &&
                        SymbolEqualityComparer.Default.Equals(parameter.Type, interfaceType)) constructorParameterWrites++;
                }
            }
            return writes == 1 && constructorParameterWrites == 1;
        }

        static List<(INamedTypeSymbol target, string file)> ReferenceExactDiTargets(CSharpCompilation comp, IEnumerable<SyntaxTree> trees,
            INamedTypeSymbol interfaceType)
        {
            var targets = new List<(INamedTypeSymbol target, string file)>();
            foreach (var tree in trees)
            {
                var model = GetSemanticModel(comp, tree);
                foreach (var invocation in tree.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>())
                {
                    var method = model.GetSymbolInfo(invocation).Symbol as IMethodSymbol;
                    if (!IsTrustedDiRegistrationMethod(method) || method.TypeArguments.Length != 2) continue;
                    if (!SymbolEqualityComparer.Default.Equals(SourceDiTarget(method.TypeArguments[0] as INamedTypeSymbol), SourceDiTarget(interfaceType))) continue;
                    var target = SourceDiTarget(method.TypeArguments[1] as INamedTypeSymbol);
                    if (!IsConcreteImplementation(target) || target.DeclaringSyntaxReferences.Length == 0) continue;
                    targets.Add((target, NormalizeRelativePath(invocation.SyntaxTree.FilePath)));
                }
            }
            return targets;
        }

        // A CompilationReference can expose a retargeted source symbol. Rebind
        // the DI target by its exact Roslyn declaration references in the owning
        // project model, never by a type name. Analyzer and fresh verifier both
        // reconstruct these models from the independently verified source graph.
        static INamedTypeSymbol SourceDiTarget(INamedTypeSymbol bound)
        {
            if (bound == null || s_projectCompilation == null) return bound;
            var declarations = bound.OriginalDefinition.DeclaringSyntaxReferences;
            if (declarations.Length == 0) return null;
            INamedTypeSymbol owned = null;
            foreach (var declaration in declarations)
            {
                if (!s_projectModels.TryGetValue(declaration.SyntaxTree, out var compilation)) return null;
                var syntax = declaration.GetSyntax() as TypeDeclarationSyntax;
                var type = syntax == null ? null : compilation.GetSemanticModel(declaration.SyntaxTree).GetDeclaredSymbol(syntax);
                if (type == null || !type.ContainingAssembly.Identity.Equals(bound.ContainingAssembly.Identity) ||
                    owned != null && !SymbolEqualityComparer.Default.Equals(owned, type)) return null;
                owned = type;
            }
            if (!bound.IsGenericType || SymbolEqualityComparer.Default.Equals(bound, bound.OriginalDefinition)) return owned;
            var arguments = new List<ITypeSymbol>();
            foreach (var argument in bound.TypeArguments)
            {
                var named = argument as INamedTypeSymbol;
                var source = named != null && named.OriginalDefinition.DeclaringSyntaxReferences.Length != 0 ? SourceDiTarget(named) : argument;
                if (source == null || source.TypeKind == TypeKind.Error) return null;
                arguments.Add(source);
            }
            return owned.Construct(arguments.ToArray());
        }

        static IMethodSymbol OwnedSourceMethod(IMethodSymbol bound)
        {
            if (bound == null || s_projectCompilation == null) return bound;
            var references = bound.OriginalDefinition.DeclaringSyntaxReferences;
            if (references.Length != 1 || IsCallSiteConstructedGenericMethod(bound)) return null;
            var type = SourceDiTarget(bound.ContainingType);
            if (type == null) return null;
            var source = references[0];
            var matches = type.GetMembers().OfType<IMethodSymbol>().Where(method =>
                method.OriginalDefinition.DeclaringSyntaxReferences.Length == 1 &&
                method.OriginalDefinition.DeclaringSyntaxReferences[0].SyntaxTree == source.SyntaxTree &&
                method.OriginalDefinition.DeclaringSyntaxReferences[0].Span == source.Span).ToList();
            return matches.Count == 1 ? matches[0] : null;
        }

        static readonly HashSet<string> DiRegistrationMethodNames = new HashSet<string>(StringComparer.Ordinal) { "AddScoped", "AddTransient", "AddSingleton" };

        // The simple name a method-group invocation binds by, or null when the
        // invoked expression has another shape (such an invocation is always bound).
        // A bound method's name always equals this identifier, so skipping other
        // names cannot hide a trusted AddScoped/AddTransient/AddSingleton call.
        static string InvokedSimpleName(ExpressionSyntax expression)
        {
            if (expression is SimpleNameSyntax simple) return simple.Identifier.ValueText;
            if (expression is MemberAccessExpressionSyntax member) return member.Name.Identifier.ValueText;
            if (expression is MemberBindingExpressionSyntax binding) return binding.Name.Identifier.ValueText;
            if (expression is AliasQualifiedNameSyntax alias) return alias.Name.Identifier.ValueText;
            if (expression is QualifiedNameSyntax qualified) return qualified.Right.Identifier.ValueText;
            return null;
        }

        // V12.3: privacy-safe engine phase counters (names, counts, milliseconds only).
        sealed class EnginePerformance
        {
            readonly Dictionary<string, long[]> _phases = new Dictionary<string, long[]>(StringComparer.Ordinal);

            long[] Slot(string phase)
            {
                long[] slot;
                if (!_phases.TryGetValue(phase, out slot)) _phases[phase] = slot = new long[2];
                return slot;
            }

            public void Count(string phase, long amount = 1) { Slot(phase)[0] += amount; }

            public IDisposable Measure(string phase)
            {
                var slot = Slot(phase);
                slot[0]++;
                return new Scope(slot);
            }

            sealed class Scope : IDisposable
            {
                readonly long[] _slot;
                readonly long _start = System.Diagnostics.Stopwatch.GetTimestamp();
                public Scope(long[] slot) { _slot = slot; }
                public void Dispose() { _slot[1] += System.Diagnostics.Stopwatch.GetTimestamp() - _start; }
            }

            public JObject ToJson()
            {
                var phases = new JObject();
                foreach (var phase in _phases.Keys.OrderBy(name => name, StringComparer.Ordinal))
                {
                    var slot = _phases[phase];
                    phases[phase] = new JObject
                    {
                        ["count"] = slot[0],
                        ["elapsedMs"] = slot[1] * 1000 / System.Diagnostics.Stopwatch.Frequency
                    };
                }
                return new JObject { ["schemaVersion"] = "trace.csharp-engine-performance/1", ["phases"] = phases };
            }
        }

        // V12.3: HOTFIX-011 resolved every interface call by rescanning the whole
        // solution (every type declaration, and binding every invocation to find DI
        // registrations): O(interface calls x solution size). The same authorities are
        // indexed once per request and looked up by exact Roslyn symbol identity.
        // Decisions are identical to the reference scan; TRACE_CSHARP_DISPATCH_INDEX_SELFCHECK=1
        // re-runs the reference scan for every lookup and fails the request on any difference.
        sealed class DispatchIndex
        {
            static readonly List<(INamedTypeSymbol target, string file)> NoRegistrations = new List<(INamedTypeSymbol target, string file)>();
            static readonly List<INamedTypeSymbol> NoTypes = new List<INamedTypeSymbol>();

            readonly CSharpCompilation _comp;
            readonly List<SyntaxTree> _trees;
            readonly EnginePerformance _perf;
            readonly bool _selfCheck;
            Dictionary<INamedTypeSymbol, List<INamedTypeSymbol>> _concreteByInterfaceDefinition;
            Dictionary<ITypeSymbol, List<(INamedTypeSymbol target, string file)>> _registrationsByService;
            readonly Dictionary<IMethodSymbol, List<IMethodSymbol>> _implementations =
                new Dictionary<IMethodSymbol, List<IMethodSymbol>>(SymbolEqualityComparer.Default);
            readonly Dictionary<ISymbol, bool> _receiverProvenance = new Dictionary<ISymbol, bool>(SymbolEqualityComparer.Default);

            public DispatchIndex(CSharpCompilation comp, IEnumerable<SyntaxTree> trees, EnginePerformance perf)
            {
                _comp = comp;
                _trees = trees.ToList();
                _perf = perf;
                _selfCheck = Environment.GetEnvironmentVariable("TRACE_CSHARP_DISPATCH_INDEX_SELFCHECK") == "1";
            }

            static Exception SelfCheckFailure(string what)
            {
                return new InvalidOperationException("DISPATCH_INDEX_SELFCHECK_MISMATCH: " + what);
            }

            // interface OriginalDefinition -> concrete source types implementing any
            // construction of it. ImplementationFor can only succeed for such a type
            // (both the direct and the closed-generic path require the interface in
            // AllInterfaces), so this is an exact superset of the reference candidates,
            // kept in the reference (tree, declaration) order.
            void EnsureTypeIndex()
            {
                if (_concreteByInterfaceDefinition != null) return;
                using (_perf.Measure("INTERFACE_IMPLEMENTATION_INDEX"))
                {
                    var index = new Dictionary<INamedTypeSymbol, List<INamedTypeSymbol>>(SymbolEqualityComparer.Default);
                    foreach (var tree in _trees)
                    {
                        var model = GetSemanticModel(_comp, tree);
                        foreach (var decl in tree.GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>())
                        {
                            var type = model.GetDeclaredSymbol(decl);
                            if (!IsConcreteImplementation(type)) continue;
                            _perf.Count("INTERFACE_IMPLEMENTATION_INDEX_TYPES");
                            var seen = new HashSet<INamedTypeSymbol>(SymbolEqualityComparer.Default);
                            foreach (var iface in type.AllInterfaces)
                            {
                                var definition = SourceDiTarget(iface.OriginalDefinition);
                                if (definition == null) continue;
                                if (!seen.Add(definition)) continue;
                                List<INamedTypeSymbol> list;
                                if (!index.TryGetValue(definition, out list)) index[definition] = list = new List<INamedTypeSymbol>();
                                list.Add(type);
                            }
                        }
                    }
                    _concreteByInterfaceDefinition = index;
                }
            }

            // exact service type (SymbolEqualityComparer.Default, as the reference) ->
            // trusted DI registrations in reference (tree, invocation) order.
            void EnsureRegistrationIndex()
            {
                if (_registrationsByService != null) return;
                using (_perf.Measure("DI_INDEX_BUILD"))
                {
                    var index = new Dictionary<ITypeSymbol, List<(INamedTypeSymbol target, string file)>>(SymbolEqualityComparer.Default);
                    foreach (var tree in _trees)
                    {
                        SemanticModel model = null;
                        foreach (var invocation in tree.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>())
                        {
                            string name = InvokedSimpleName(invocation.Expression);
                            if (name != null && !DiRegistrationMethodNames.Contains(name)) continue;
                            _perf.Count("DI_INDEX_BOUND_INVOCATIONS");
                            if (model == null) model = GetSemanticModel(_comp, tree);
                            var method = model.GetSymbolInfo(invocation).Symbol as IMethodSymbol;
                            if (!IsTrustedDiRegistrationMethod(method) || method.TypeArguments.Length != 2) continue;
                            var target = SourceDiTarget(method.TypeArguments[1] as INamedTypeSymbol);
                            if (!IsConcreteImplementation(target) || target.DeclaringSyntaxReferences.Length == 0) continue;
                            List<(INamedTypeSymbol target, string file)> list;
                            var service = SourceDiTarget(method.TypeArguments[0] as INamedTypeSymbol);
                            if (service == null) continue;
                            if (!index.TryGetValue(service, out list)) index[service] = list = new List<(INamedTypeSymbol target, string file)>();
                            list.Add((target, NormalizeRelativePath(invocation.SyntaxTree.FilePath)));
                            _perf.Count("DI_INDEX_REGISTRATIONS");
                        }
                    }
                    _registrationsByService = index;
                }
            }

            public List<IMethodSymbol> Implementations(IMethodSymbol interfaceMethod)
            {
                List<IMethodSymbol> cached;
                if (_implementations.TryGetValue(interfaceMethod, out cached))
                {
                    _perf.Count("INTERFACE_IMPLEMENTATION_CACHE_HIT");
                    return cached;
                }
                EnsureTypeIndex();
                var implementations = new List<IMethodSymbol>();
                using (_perf.Measure("INTERFACE_IMPLEMENTATION_LOOKUP"))
                {
                    List<INamedTypeSymbol> candidates;
                    var definition = SourceDiTarget(interfaceMethod.ContainingType?.OriginalDefinition);
                    if (definition == null || !_concreteByInterfaceDefinition.TryGetValue(definition, out candidates)) candidates = NoTypes;
                    foreach (var type in candidates)
                    {
                        var implementation = ImplementationFor(type, interfaceMethod);
                        if (implementation == null || implementation.DeclaringSyntaxReferences.Length == 0) continue;
                        if (!implementations.Any(existing => SymbolEqualityComparer.Default.Equals(existing, implementation))) implementations.Add(implementation);
                    }
                }
                if (_selfCheck)
                {
                    _perf.Count("DISPATCH_INDEX_SELFCHECK");
                    var reference = ReferenceConcreteImplementations(_comp, _trees, interfaceMethod);
                    if (reference.Count != implementations.Count ||
                        reference.Where((item, index) => !SymbolEqualityComparer.Default.Equals(item, implementations[index])).Any())
                    {
                        throw SelfCheckFailure("implementations");
                    }
                }
                _implementations[interfaceMethod] = implementations;
                return implementations;
            }

            public List<(INamedTypeSymbol target, string file)> Registrations(INamedTypeSymbol serviceType)
            {
                EnsureRegistrationIndex();
                List<(INamedTypeSymbol target, string file)> registrations;
                var ownedService = SourceDiTarget(serviceType);
                if (ownedService == null || !_registrationsByService.TryGetValue(ownedService, out registrations)) registrations = NoRegistrations;
                if (_selfCheck)
                {
                    _perf.Count("DISPATCH_INDEX_SELFCHECK");
                    var reference = ReferenceExactDiTargets(_comp, _trees, serviceType);
                    if (reference.Count != registrations.Count ||
                        reference.Where((item, index) => !SymbolEqualityComparer.Default.Equals(item.target, registrations[index].target) ||
                            item.file != registrations[index].file).Any())
                    {
                        throw SelfCheckFailure("registrations");
                    }
                }
                return registrations;
            }

            bool AssignedOnlyFromConstructor(ISymbol receiver, ITypeSymbol interfaceType)
            {
                // The scan depends only on the receiver and on interfaceType, which the
                // caller has already proven Default-equal to the receiver's type.
                bool cached;
                if (_receiverProvenance.TryGetValue(receiver, out cached))
                {
                    _perf.Count("DI_RECEIVER_PROVENANCE_CACHE_HIT");
                }
                else
                {
                    using (_perf.Measure("DI_RECEIVER_PROVENANCE_SCAN"))
                    {
                        cached = IsReceiverAssignedOnlyFromConstructorParameter(_comp, receiver, interfaceType);
                    }
                    _receiverProvenance[receiver] = cached;
                }
                if (_selfCheck && cached != IsReceiverAssignedOnlyFromConstructorParameter(_comp, receiver, interfaceType))
                {
                    throw SelfCheckFailure("receiver provenance");
                }
                return cached;
            }

            public IMethodSymbol ResolveInterfaceDispatch(SemanticModel callerModel, InvocationExpressionSyntax invocation, IMethodSymbol interfaceMethod,
                out string proof, out string rejectionReason, out string authorityFile)
            {
                using (_perf.Measure("INTERFACE_DISPATCH_RESOLUTION"))
                {
                    proof = null;
                    rejectionReason = "INTERFACE_IMPLEMENTATION_NOT_UNIQUE";
                    authorityFile = null;
                    // Shared by Analyze and verify_relation, and decided before the
                    // index/reference lookups, so neither path nor the self-check can
                    // evaluate (or disagree on) this shape.
                    if (IsCallSiteConstructedGenericMethod(interfaceMethod))
                    {
                        rejectionReason = "INTERFACE_GENERIC_METHOD_DISPATCH_UNSUPPORTED";
                        return null;
                    }
                    var implementations = Implementations(interfaceMethod);
                    var registrations = Registrations(interfaceMethod.ContainingType);
                    if (registrations.Count == 0)
                    {
                        if (implementations.Count == 1)
                        {
                            proof = "AST_INTERFACE_DISPATCH_UNIQUE";
                            return implementations[0];
                        }
                        rejectionReason = implementations.Count == 0 ? "DI_REGISTRATION_NOT_FOUND" : "INTERFACE_IMPLEMENTATION_NOT_UNIQUE";
                        return null;
                    }
                    if (registrations.Count != 1)
                    {
                        rejectionReason = "DI_REGISTRATION_AMBIGUOUS";
                        return null;
                    }
                    if (!IsConstructorInjectedReceiver(_comp, callerModel, invocation, interfaceMethod.ContainingType, AssignedOnlyFromConstructor))
                    {
                        rejectionReason = "DI_RECEIVER_PROVENANCE_UNRESOLVED";
                        return null;
                    }
                    var selected = ImplementationFor(registrations[0].target, interfaceMethod);
                    if (selected == null || !implementations.Any(item => SymbolEqualityComparer.Default.Equals(item, selected)))
                    {
                        rejectionReason = "DI_TARGET_IMPLEMENTATION_UNRESOLVED";
                        return null;
                    }
                    proof = "AST_INTERFACE_DISPATCH_DI";
                    authorityFile = registrations[0].file;
                    return selected;
                }
            }
        }

        static JObject Analyze(JArray filesToken)
        {
            var perf = new EnginePerformance();
            var totalPhase = perf.Measure("ANALYZE_TOTAL");
            var parsedFiles = new List<(string path, string content, SyntaxTree tree)>();
            using (perf.Measure("SOURCE_PARSE"))
            {
                foreach (JObject fileObj in filesToken)
                {
                    string rawPath = (string)fileObj["path"];
                    string path = NormalizeRelativePath(rawPath);
                    string content = (string)fileObj["content"] ?? "";
                    var tree = ParseSource(content, path: path);
                    parsedFiles.Add((path, content, tree));
                }
            }
            perf.Count("SOURCE_FILES", parsedFiles.Count);

            CSharpCompilation comp;
            using (perf.Measure("COMPILATION_BUILD"))
            {
                comp = BuildCompilation(parsedFiles.Select(f => f.tree));
            }
            var dispatchIndex = new DispatchIndex(comp, parsedFiles.Select(f => f.tree), perf);

            var nodes = new JArray();
            var relations = new JArray();
            var rejections = new JArray();

            // Track callables: map from "file#line#col" -> candidateKey
            var callableKeyByDecl = new Dictionary<string, string>();
            var callableKeyBySymbol = new Dictionary<string, string>();
            var entityKeyByIdentity = new Dictionary<string, string>(StringComparer.Ordinal);
            var sourceTypesByIdentity = new Dictionary<string, INamedTypeSymbol>(StringComparer.Ordinal);
            var typeAnchorsByIdentity = new Dictionary<string, JObject>(StringComparer.Ordinal);
            var tableIdentityByEntityIdentity = new Dictionary<string, string>(StringComparer.Ordinal);
            // Store invocation info for second pass
            var pendingCalls = new List<(string callerKey, SyntaxTree callerTree, MethodDeclarationSyntax methodDecl)>();

            // Add an entity node only when Roslyn has an exact source declaration
            // for the closed EF type.  This keeps open/external generic types and
            // simple-name lookups out of the evidence graph.
            Func<INamedTypeSymbol, string, string> ensureEntityNode = (entityType, authority) =>
            {
                if (entityType == null || entityType.TypeKind == TypeKind.Error) return null;
                string identity = entityType.ToDisplayString();
                if (entityKeyByIdentity.TryGetValue(identity, out var existing)) return existing;
                if (!sourceTypesByIdentity.ContainsKey(identity) || !typeAnchorsByIdentity.TryGetValue(identity, out var anchor)) return null;
                string file = NormalizeRelativePath((string)anchor["file"]);
                string key = SanitizeKey("entity:" + file + ":" + identity);
                nodes.Add(new JObject
                {
                    ["candidateKey"] = key,
                    ["candidateType"] = "NODE",
                    ["languageId"] = "csharp",
                    ["nodeKind"] = "data_entity",
                    ["name"] = entityType.Name,
                    ["canonicalSymbol"] = identity,
                    ["sourceAnchor"] = anchor.DeepClone(),
                    ["verificationState"] = "CONFIRMED",
                    ["metadata"] = new JObject { ["authority"] = authority }
                });
                entityKeyByIdentity[identity] = key;
                perf.Count("ENTITY_DISCOVERY");
                return key;
            };

            var declarationPhase = perf.Measure("DECLARATION_DISCOVERY");
            foreach (var fileInfo in parsedFiles)
            {
                string file = fileInfo.path;
                var tree = fileInfo.tree;
                var root = tree.GetRoot();
                var model = GetSemanticModel(comp, tree);

                // 1. Module node
                string moduleKey = SanitizeKey("module:" + file);
                var moduleAnchor = new JObject
                {
                    ["file"] = file,
                    ["line"] = 1,
                    ["column"] = 0
                };
                var moduleNode = new JObject
                {
                    ["candidateKey"] = moduleKey,
                    ["candidateType"] = "NODE",
                    ["languageId"] = "csharp",
                    ["nodeKind"] = "module",
                    ["name"] = file,
                    ["canonicalSymbol"] = file,
                    ["sourceAnchor"] = moduleAnchor,
                    ["verificationState"] = "CONFIRMED"
                };
                nodes.Add(moduleNode);

                // 2. Types in file
                var typeDeclarations = root.DescendantNodes().OfType<BaseTypeDeclarationSyntax>();
                foreach (var typeDecl in typeDeclarations)
                {
                    var typeSymbol = model.GetDeclaredSymbol(typeDecl);
                    if (typeSymbol == null) continue;

                    var typeSpan = typeDecl.Identifier.GetLocation().GetLineSpan();
                    int typeLine = typeSpan.StartLinePosition.Line + 1;
                    int typeCol = typeSpan.StartLinePosition.Character;

                    string typeName = typeSymbol.Name;
                    string typeCanonical = typeSymbol.ToDisplayString();
                    string typeKey = SanitizeKey("type:" + file + ":" + typeCanonical);

                    var typeAnchor = new JObject
                    {
                        ["file"] = file,
                        ["line"] = typeLine,
                        ["column"] = typeCol
                    };
                    var namedSourceType = typeSymbol as INamedTypeSymbol;
                    if (namedSourceType != null)
                    {
                        sourceTypesByIdentity[typeCanonical] = namedSourceType;
                        typeAnchorsByIdentity[typeCanonical] = typeAnchor.DeepClone() as JObject;
                    }
                    var typeNode = new JObject
                    {
                        ["candidateKey"] = typeKey,
                        ["candidateType"] = "NODE",
                        ["languageId"] = "csharp",
                        ["nodeKind"] = "type",
                        ["name"] = typeName,
                        ["canonicalSymbol"] = typeCanonical,
                        ["sourceAnchor"] = typeAnchor,
                        ["verificationState"] = "CONFIRMED"
                    };
                    nodes.Add(typeNode);

                    string mappedTable;
                    string mappedSchema;
                    AttributeData tableAttribute;
                    if (TryGetTableMapping(typeSymbol as INamedTypeSymbol, out mappedTable, out mappedSchema, out tableAttribute))
                    {
                        perf.Count("TABLE_MAPPING_DISCOVERY");
                        string entityKey = SanitizeKey("entity:" + file + ":" + typeCanonical);
                        string tableIdentity = string.IsNullOrEmpty(mappedSchema) ? mappedTable : mappedSchema + "." + mappedTable;
                        string tableKey = SanitizeKey("table:" + file + ":" + typeCanonical + ":" + tableIdentity);
                        var mappingSpan = tableAttribute.ApplicationSyntaxReference.GetSyntax().GetLocation().GetLineSpan();
                        var mappingAnchor = new JObject
                        {
                            ["file"] = file,
                            ["line"] = mappingSpan.StartLinePosition.Line + 1,
                            ["column"] = mappingSpan.StartLinePosition.Character
                        };
                        nodes.Add(new JObject
                        {
                            ["candidateKey"] = entityKey,
                            ["candidateType"] = "NODE",
                            ["languageId"] = "csharp",
                            ["nodeKind"] = "data_entity",
                            ["name"] = typeName,
                            ["canonicalSymbol"] = typeCanonical,
                            ["sourceAnchor"] = typeAnchor,
                            ["verificationState"] = "CONFIRMED"
                        });
                        nodes.Add(new JObject
                        {
                            ["candidateKey"] = tableKey,
                            ["candidateType"] = "NODE",
                            ["languageId"] = "csharp",
                            ["nodeKind"] = "data_table",
                            ["name"] = tableIdentity,
                            ["canonicalSymbol"] = tableIdentity,
                            ["sourceAnchor"] = mappingAnchor,
                            ["verificationState"] = "CONFIRMED",
                            ["metadata"] = new JObject { ["table"] = mappedTable, ["schema"] = mappedSchema }
                        });
                        relations.Add(new JObject
                        {
                            ["candidateKey"] = SanitizeKey("maps_to:" + entityKey + ":" + tableKey + ":" +
                                (mappingSpan.StartLinePosition.Line + 1) + ":" + mappingSpan.StartLinePosition.Character),
                            ["candidateType"] = "RELATION",
                            ["languageId"] = "csharp",
                            ["relationKind"] = "maps_to",
                            ["from"] = entityKey,
                            ["to"] = tableKey,
                            ["verificationState"] = "CONFIRMED",
                            ["sourceAnchor"] = mappingAnchor,
                            ["proof"] = "TRUSTED_TABLE_ATTRIBUTE"
                        });
                        entityKeyByIdentity[typeCanonical] = entityKey;
                        tableIdentityByEntityIdentity[typeCanonical] = tableIdentity;
                    }

                    // contains: module -> type
                    relations.Add(new JObject
                    {
                        ["candidateKey"] = SanitizeKey("contains:" + moduleKey + ":" + typeKey),
                        ["candidateType"] = "RELATION",
                        ["languageId"] = "csharp",
                        ["relationKind"] = "contains",
                        ["from"] = moduleKey,
                        ["to"] = typeKey,
                        ["verificationState"] = "CONFIRMED",
                        ["sourceAnchor"] = typeAnchor,
                        ["proof"] = "AST_CONTAINS"
                    });

                    // Check if ASP.NET controller
                    var namedType = typeSymbol as INamedTypeSymbol;
                    bool isController = IsProvenController(namedType);

                    // Members: Fields & Properties & Methods
                    if (typeDecl is TypeDeclarationSyntax typeWithMembers)
                    {
                        foreach (var member in typeWithMembers.Members)
                        {
                            if (member is FieldDeclarationSyntax fieldDecl)
                            {
                                foreach (var variable in fieldDecl.Declaration.Variables)
                                {
                                    var fieldSym = model.GetDeclaredSymbol(variable);
                                    if (fieldSym == null) continue;

                                    var fSpan = variable.Identifier.GetLocation().GetLineSpan();
                                    int fLine = fSpan.StartLinePosition.Line + 1;
                                    int fCol = fSpan.StartLinePosition.Character;
                                    string fName = fieldSym.Name;
                                    string fCanonical = typeCanonical + "." + fName;
                                    string fKey = SanitizeKey("member:" + file + ":" + fCanonical);

                                    var fAnchor = new JObject
                                    {
                                        ["file"] = file,
                                        ["line"] = fLine,
                                        ["column"] = fCol
                                    };
                                    nodes.Add(new JObject
                                    {
                                        ["candidateKey"] = fKey,
                                        ["candidateType"] = "NODE",
                                        ["languageId"] = "csharp",
                                        ["nodeKind"] = "member",
                                        ["name"] = fName,
                                        ["canonicalSymbol"] = fCanonical,
                                        ["sourceAnchor"] = fAnchor,
                                        ["verificationState"] = "CONFIRMED"
                                    });
                                    relations.Add(new JObject
                                    {
                                        ["candidateKey"] = SanitizeKey("contains:" + typeKey + ":" + fKey),
                                        ["candidateType"] = "RELATION",
                                        ["languageId"] = "csharp",
                                        ["relationKind"] = "contains",
                                        ["from"] = typeKey,
                                        ["to"] = fKey,
                                        ["verificationState"] = "CONFIRMED",
                                        ["sourceAnchor"] = fAnchor,
                                        ["proof"] = "AST_CONTAINS"
                                    });
                                }
                            }
                            else if (member is PropertyDeclarationSyntax propDecl)
                            {
                                var propSym = model.GetDeclaredSymbol(propDecl);
                                if (propSym == null) continue;

                                var pSpan = propDecl.Identifier.GetLocation().GetLineSpan();
                                int pLine = pSpan.StartLinePosition.Line + 1;
                                int pCol = pSpan.StartLinePosition.Character;
                                string pName = propSym.Name;
                                string pCanonical = typeCanonical + "." + pName;
                                string pKey = SanitizeKey("member:" + file + ":" + pCanonical);

                                var pAnchor = new JObject
                                {
                                    ["file"] = file,
                                    ["line"] = pLine,
                                    ["column"] = pCol
                                };
                                nodes.Add(new JObject
                                {
                                    ["candidateKey"] = pKey,
                                    ["candidateType"] = "NODE",
                                    ["languageId"] = "csharp",
                                    ["nodeKind"] = "member",
                                    ["name"] = pName,
                                    ["canonicalSymbol"] = pCanonical,
                                    ["sourceAnchor"] = pAnchor,
                                    ["verificationState"] = "CONFIRMED"
                                });
                                relations.Add(new JObject
                                {
                                    ["candidateKey"] = SanitizeKey("contains:" + typeKey + ":" + pKey),
                                    ["candidateType"] = "RELATION",
                                    ["languageId"] = "csharp",
                                    ["relationKind"] = "contains",
                                    ["from"] = typeKey,
                                    ["to"] = pKey,
                                    ["verificationState"] = "CONFIRMED",
                                    ["sourceAnchor"] = pAnchor,
                                    ["proof"] = "AST_CONTAINS"
                                });
                            }
                            else if (member is ConstructorDeclarationSyntax ctorDecl)
                            {
                                var ctorSym = model.GetDeclaredSymbol(ctorDecl);
                                if (ctorSym == null) continue;

                                var cSpan = ctorDecl.Identifier.GetLocation().GetLineSpan();
                                int cLine = cSpan.StartLinePosition.Line + 1;
                                int cCol = cSpan.StartLinePosition.Character;
                                string cName = "constructor";
                                string cCanonical = typeCanonical + ".constructor";
                                string cKey = SanitizeKey("callable:" + file + ":" + typeCanonical + ":ctor:" + cLine + ":" + cCol);

                                var cAnchor = new JObject
                                {
                                    ["file"] = file,
                                    ["line"] = cLine,
                                    ["column"] = cCol
                                };
                                nodes.Add(new JObject
                                {
                                    ["candidateKey"] = cKey,
                                    ["candidateType"] = "NODE",
                                    ["languageId"] = "csharp",
                                    ["nodeKind"] = "callable",
                                    ["name"] = cName,
                                    ["canonicalSymbol"] = cCanonical,
                                    ["sourceAnchor"] = cAnchor,
                                    ["verificationState"] = "CONFIRMED"
                                });
                                relations.Add(new JObject
                                {
                                    ["candidateKey"] = SanitizeKey("contains:" + typeKey + ":" + cKey),
                                    ["candidateType"] = "RELATION",
                                    ["languageId"] = "csharp",
                                    ["relationKind"] = "contains",
                                    ["from"] = typeKey,
                                    ["to"] = cKey,
                                    ["verificationState"] = "CONFIRMED",
                                    ["sourceAnchor"] = cAnchor,
                                    ["proof"] = "AST_CONTAINS"
                                });
                                callableKeyByDecl[file + "#" + cLine + "#" + cCol] = cKey;
                                string ctorSig = typeCanonical + ".ctor(" + string.Join(",", ctorSym.Parameters.Select(p => p.Type.ToDisplayString())) + ")";
                                callableKeyBySymbol[ctorSig] = cKey;
                            }
                            else if (member is MethodDeclarationSyntax methodDecl)
                            {
                                var methodSym = model.GetDeclaredSymbol(methodDecl);
                                if (methodSym == null) continue;

                                var mSpan = methodDecl.Identifier.GetLocation().GetLineSpan();
                                int mLine = mSpan.StartLinePosition.Line + 1;
                                int mCol = mSpan.StartLinePosition.Character;
                                string mName = methodSym.Name;
                                string mCanonical = typeCanonical + "." + mName;
                                string mKey = SanitizeKey("callable:" + file + ":" + typeCanonical + ":" + mName + ":" + mLine + ":" + mCol);

                                var mAnchor = new JObject
                                {
                                    ["file"] = file,
                                    ["line"] = mLine,
                                    ["column"] = mCol
                                };
                                nodes.Add(new JObject
                                {
                                    ["candidateKey"] = mKey,
                                    ["candidateType"] = "NODE",
                                    ["languageId"] = "csharp",
                                    ["nodeKind"] = "callable",
                                    ["name"] = mName,
                                    ["canonicalSymbol"] = mCanonical,
                                    ["sourceAnchor"] = mAnchor,
                                    ["verificationState"] = "CONFIRMED"
                                });
                                relations.Add(new JObject
                                {
                                    ["candidateKey"] = SanitizeKey("contains:" + typeKey + ":" + mKey),
                                    ["candidateType"] = "RELATION",
                                    ["languageId"] = "csharp",
                                    ["relationKind"] = "contains",
                                    ["from"] = typeKey,
                                    ["to"] = mKey,
                                    ["verificationState"] = "CONFIRMED",
                                    ["sourceAnchor"] = mAnchor,
                                    ["proof"] = "AST_CONTAINS"
                                });
                                callableKeyByDecl[file + "#" + mLine + "#" + mCol] = mKey;
                                string mSig = typeCanonical + "." + mName + "(" + string.Join(",", methodSym.Parameters.Select(p => p.Type.ToDisplayString())) + ")";
                                callableKeyBySymbol[mSig] = mKey;
                                pendingCalls.Add((mKey, tree, methodDecl));

                                // ASP.NET endpoint detection on action methods (BANK HOTFIX-015:
                                // exact selector identity; unresolved routes are diagnostics only)
                                if (isController && IsProvenActionMethod(methodSym))
                                {
                                    foreach (var selector in ResolveEndpointSelectors(namedType, methodSym, methodDecl.Identifier.GetLocation()))
                                    {
                                        var epSpan = selector.Anchor.GetLineSpan();
                                        int epLine = epSpan.StartLinePosition.Line + 1;
                                        int epCol = epSpan.StartLinePosition.Character;
                                        var epAnchor = new JObject
                                        {
                                            ["file"] = file,
                                            ["line"] = epLine,
                                            ["column"] = epCol
                                        };

                                        if (selector.Route == null)
                                        {
                                            // No endpoint node, no routes_to, no invented route. The
                                            // action stays analyzed; the selector remains a possible
                                            // provider (an unproven competitor) for its HTTP method.
                                            rejections.Add(new JObject
                                            {
                                                ["candidateType"] = "NODE",
                                                ["kind"] = "endpoint",
                                                ["from"] = mKey,
                                                ["reasonCode"] = selector.ReasonCode,
                                                ["httpMethod"] = selector.HttpMethod,
                                                ["sourceAnchor"] = epAnchor
                                            });
                                            continue;
                                        }

                                        string httpMethod = selector.HttpMethod;
                                        string fullRoute = selector.Route;
                                        string epName = httpMethod + " " + fullRoute;
                                        string epKey = EndpointCandidateKey(file, httpMethod, fullRoute, epLine, epCol);

                                        var epNode = new JObject
                                        {
                                            ["candidateKey"] = epKey,
                                            ["candidateType"] = "NODE",
                                            ["languageId"] = "csharp",
                                            ["nodeKind"] = "endpoint",
                                            ["name"] = epName,
                                            ["canonicalSymbol"] = epName,
                                            ["sourceAnchor"] = epAnchor,
                                            ["verificationState"] = "CONFIRMED",
                                            ["metadata"] = new JObject
                                            {
                                                ["httpMethod"] = httpMethod,
                                                ["route"] = fullRoute
                                            }
                                        };
                                        nodes.Add(epNode);

                                        relations.Add(new JObject
                                        {
                                            ["candidateKey"] = SanitizeKey("routes_to:" + epKey + ":" + mKey),
                                            ["candidateType"] = "RELATION",
                                            ["languageId"] = "csharp",
                                            ["relationKind"] = "routes_to",
                                            ["from"] = epKey,
                                            ["to"] = mKey,
                                            ["verificationState"] = "CONFIRMED",
                                            ["sourceAnchor"] = epAnchor,
                                            ["proof"] = "AST_ROUTE"
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }

            declarationPhase.Dispose();
            perf.Count("CALLABLES", pendingCalls.Count);

            // 3. Second pass: Invocation expression calls
            var callPhase = perf.Measure("CALL_RELATION_DISCOVERY");
            foreach (var callItem in pendingCalls)
            {
                var callerKey = callItem.callerKey;
                var tree = callItem.callerTree;
                var methodDecl = callItem.methodDecl;
                var model = GetSemanticModel(comp, tree);

                var invocations = methodDecl.DescendantNodes().OfType<InvocationExpressionSyntax>();
                foreach (var inv in invocations)
                {
                    var symInfo = model.GetSymbolInfo(inv);
                    if (symInfo.Symbol == null || symInfo.CandidateReason != CandidateReason.None)
                    {
                        continue; // Ambiguous or unresolved
                    }

                    var targetMethod = symInfo.Symbol as IMethodSymbol;
                    if (targetMethod == null) continue;

                    // Disallow dynamic or reflection
                    if (targetMethod.ReceiverType != null && targetMethod.ReceiverType.TypeKind == TypeKind.Dynamic)
                    {
                        continue;
                    }
                    if (targetMethod.ContainingType?.ToDisplayString() == "System.Reflection.MethodInfo" && targetMethod.Name == "Invoke")
                    {
                        continue;
                    }

                    string relationProof = "AST_CALL";
                    string dispatchAuthorityFile = null;
                    string dispatchInterfaceFile = null;
                    if (targetMethod.ContainingType?.TypeKind == TypeKind.Interface)
                    {
                        var interfaceDeclaration = targetMethod.DeclaringSyntaxReferences.FirstOrDefault();
                        if (interfaceDeclaration == null) continue;
                        dispatchInterfaceFile = NormalizeRelativePath(interfaceDeclaration.SyntaxTree.FilePath);
                        string dispatchProof;
                        string dispatchRejection;
                        var resolvedTarget = dispatchIndex.ResolveInterfaceDispatch(model, inv,
                            targetMethod, out dispatchProof, out dispatchRejection, out dispatchAuthorityFile);
                        if (resolvedTarget == null)
                        {
                            var rejectedSpan = inv.GetLocation().GetLineSpan();
                            rejections.Add(new JObject
                            {
                                ["candidateType"] = "RELATION",
                                ["relationKind"] = "calls",
                                ["from"] = callerKey,
                                ["reasonCode"] = dispatchRejection,
                                ["sourceAnchor"] = new JObject
                                {
                                    ["file"] = NormalizeRelativePath(tree.FilePath),
                                    ["line"] = rejectedSpan.StartLinePosition.Line + 1,
                                    ["column"] = rejectedSpan.StartLinePosition.Character
                                }
                            });
                            continue;
                        }
                        targetMethod = resolvedTarget;
                        relationProof = dispatchProof;
                    }

                    // Check if target method has source declaration
                    var declRef = targetMethod.DeclaringSyntaxReferences.FirstOrDefault();
                    if (declRef == null) continue;

                    var targetSpan = declRef.GetSyntax().GetLocation().GetLineSpan();
                    string targetFile = NormalizeRelativePath(declRef.SyntaxTree.FilePath);
                    int targetLine = targetSpan.StartLinePosition.Line + 1;
                    int targetCol = targetSpan.StartLinePosition.Character;

                    // Match against known callable keys
                    string targetKey = null;
                    string sig = targetMethod.ContainingType.ToDisplayString() + "." + targetMethod.Name + "(" + string.Join(",", targetMethod.Parameters.Select(p => p.Type.ToDisplayString())) + ")";
                    if (callableKeyBySymbol.TryGetValue(sig, out targetKey))
                    {
                        // Resolved by signature
                    }
                    else
                    {
                        var methodSyntax = declRef.GetSyntax() as MethodDeclarationSyntax;
                        var identSpan = (methodSyntax?.Identifier.GetLocation() ?? declRef.GetSyntax().GetLocation()).GetLineSpan();
                        int idLine = identSpan.StartLinePosition.Line + 1;
                        int idCol = identSpan.StartLinePosition.Character;
                        string lookupExact = targetFile + "#" + idLine + "#" + idCol;
                        if (callableKeyByDecl.TryGetValue(lookupExact, out targetKey))
                        {
                            // Found exact
                        }
                    }

                    if (targetKey != null)
                    {
                        var callsiteSpan = inv.GetLocation().GetLineSpan();
                        int csLine = callsiteSpan.StartLinePosition.Line + 1;
                        int csCol = callsiteSpan.StartLinePosition.Character;
                        string csFile = NormalizeRelativePath(tree.FilePath);

                        var csAnchor = new JObject
                        {
                            ["file"] = csFile,
                            ["line"] = csLine,
                            ["column"] = csCol
                        };

                        string callKey = SanitizeKey("calls:" + callerKey + ":" + targetKey + ":" + csLine + ":" + csCol);
                        var relation = new JObject
                        {
                            ["candidateKey"] = callKey,
                            ["candidateType"] = "RELATION",
                            ["languageId"] = "csharp",
                            ["relationKind"] = "calls",
                            ["from"] = callerKey,
                            ["to"] = targetKey,
                            ["verificationState"] = "CONFIRMED",
                            ["sourceAnchor"] = csAnchor,
                            ["proof"] = relationProof
                        };
                        if (dispatchInterfaceFile != null)
                        {
                            relation["metadata"] = new JObject
                            {
                                ["dispatchInterfaceFile"] = dispatchInterfaceFile,
                                ["dispatchAuthorityFile"] = dispatchAuthorityFile
                            };
                        }
                        relations.Add(relation);
                    }
                }
            }

            callPhase.Dispose();

            // 4. Exact repository/data-access method -> data authority.
            // Duplicate-relation guard: exact candidate-key set (was a linear scan of
            // every relation per data access).
            var dataPhase = perf.Measure("DATA_AUTHORITY_DISCOVERY");
            var relationKeys = new HashSet<string>(relations.OfType<JObject>().Select(item => (string)item["candidateKey"]), StringComparer.Ordinal);
            Action<JObject> addRelation = relation => { relations.Add(relation); relationKeys.Add((string)relation["candidateKey"]); };
            foreach (var callItem in pendingCalls)
            {
                var model = GetSemanticModel(comp, callItem.callerTree);
                // Object construction is never data-access evidence: `new Entity()`
                // proves only that an instance was created, not that the method read
                // persisted data. A mapped entity, or the method's own declared return
                // type, stops fail-closed; arbitrary DTO/view-model construction is
                // ignored.
                foreach (var creation in callItem.methodDecl.DescendantNodes().OfType<ObjectCreationExpressionSyntax>())
                {
                    var entityType = model.GetTypeInfo(creation).Type as INamedTypeSymbol;
                    if (entityType == null) continue;
                    var callerMethod = model.GetDeclaredSymbol(callItem.methodDecl);
                    bool mappedEntity = entityKeyByIdentity.ContainsKey(entityType.ToDisplayString());
                    bool returnedSourceType = entityType.DeclaringSyntaxReferences.Length > 0 && callerMethod != null &&
                        SymbolEqualityComparer.Default.Equals(callerMethod.ReturnType, entityType);
                    if (!mappedEntity && !returnedSourceType) continue;
                    var rejectedSpan = creation.GetLocation().GetLineSpan();
                    rejections.Add(new JObject
                    {
                        ["candidateType"] = "RELATION",
                        ["relationKind"] = "reads",
                        ["from"] = callItem.callerKey,
                        ["reasonCode"] = "REPOSITORY_ENTITY_UNRESOLVED",
                        ["sourceAnchor"] = new JObject
                        {
                            ["file"] = NormalizeRelativePath(creation.SyntaxTree.FilePath),
                            ["line"] = rejectedSpan.StartLinePosition.Line + 1,
                            ["column"] = rejectedSpan.StartLinePosition.Character
                        }
                    });
                }


                // Exact ADO.NET subset: a compile-time constant assigned to the genuine
                // System.Data.Common.DbCommand.CommandText property, containing exactly
                // one static FROM target and no JOIN/comment/dynamic identifier.
                foreach (var assignment in callItem.methodDecl.DescendantNodes().OfType<AssignmentExpressionSyntax>())
                {
                    var property = model.GetSymbolInfo(assignment.Left).Symbol as IPropertySymbol;
                    if (!IsTrustedCommandTextProperty(property)) continue;
                    perf.Count("STATIC_SQL_DISCOVERY");
                    var constant = model.GetConstantValue(assignment.Right);
                    var assignmentSpan = assignment.GetLocation().GetLineSpan();
                    int line = assignmentSpan.StartLinePosition.Line + 1;
                    int column = assignmentSpan.StartLinePosition.Character;
                    string file = NormalizeRelativePath(assignment.SyntaxTree.FilePath);
                    var anchor = new JObject { ["file"] = file, ["line"] = line, ["column"] = column };
                    string table;
                    string schema;
                    if (!constant.HasValue || !(constant.Value is string) ||
                        !TryParseSingleStaticSqlTable((string)constant.Value, out table, out schema))
                    {
                        rejections.Add(new JObject
                        {
                            ["candidateType"] = "RELATION", ["relationKind"] = "reads", ["from"] = callItem.callerKey,
                            ["reasonCode"] = "DYNAMIC_SQL_UNVERIFIED", ["sourceAnchor"] = anchor
                        });
                        continue;
                    }
                    string identity = string.IsNullOrEmpty(schema) ? table : schema + "." + table;
                    string tableKey = SanitizeKey("table_sql:" + file + ":" + identity + ":" + line + ":" + column);
                    nodes.Add(new JObject
                    {
                        ["candidateKey"] = tableKey, ["candidateType"] = "NODE", ["languageId"] = "csharp",
                        ["nodeKind"] = "data_table", ["name"] = identity, ["canonicalSymbol"] = identity,
                        ["sourceAnchor"] = anchor, ["verificationState"] = "CONFIRMED",
                        ["metadata"] = new JObject { ["table"] = table, ["schema"] = schema, ["authority"] = "STATIC_SQL" }
                    });
                    addRelation(new JObject
                    {
                        ["candidateKey"] = SanitizeKey("reads:" + callItem.callerKey + ":" + tableKey + ":" + line + ":" + column),
                        ["candidateType"] = "RELATION", ["languageId"] = "csharp", ["relationKind"] = "reads",
                        ["from"] = callItem.callerKey, ["to"] = tableKey, ["verificationState"] = "CONFIRMED",
                        ["sourceAnchor"] = anchor, ["proof"] = "TRUSTED_ADONET_STATIC_SQL"
                    });
                }

                // EF Core subset: only a trusted framework DbSet<T> property,
                // DbContext.Set<T>() call, or relational ToTable invocation can
                // create downstream evidence.  The closed T must be an exact
                // source type in this compilation.
                foreach (var memberAccess in callItem.methodDecl.DescendantNodes().OfType<MemberAccessExpressionSyntax>())
                {
                    var property = model.GetSymbolInfo(memberAccess).Symbol as IPropertySymbol;
                    INamedTypeSymbol entityType;
                    if (!IsTrustedDbSetType(property?.Type, out entityType)) continue;
                    string entityKey = ensureEntityNode(entityType, "EF_CORE_ENTITY");
                    if (entityKey == null)
                    {
                        var rejectedSpan = memberAccess.GetLocation().GetLineSpan();
                        rejections.Add(new JObject
                        {
                            ["candidateType"] = "RELATION", ["relationKind"] = "reads", ["from"] = callItem.callerKey,
                            ["reasonCode"] = "GENERIC_TYPE_ARGUMENT_UNRESOLVED",
                            ["sourceAnchor"] = new JObject
                            {
                                ["file"] = NormalizeRelativePath(memberAccess.SyntaxTree.FilePath),
                                ["line"] = rejectedSpan.StartLinePosition.Line + 1,
                                ["column"] = rejectedSpan.StartLinePosition.Character
                            }
                        });
                        continue;
                    }
                    var span = memberAccess.GetLocation().GetLineSpan();
                    string file = NormalizeRelativePath(memberAccess.SyntaxTree.FilePath);
                    int line = span.StartLinePosition.Line + 1;
                    int column = span.StartLinePosition.Character;
                    string relationKey = SanitizeKey("reads:" + callItem.callerKey + ":" + entityKey + ":" + line + ":" + column);
                    if (relationKeys.Contains(relationKey)) continue;
                    addRelation(new JObject
                    {
                        ["candidateKey"] = relationKey, ["candidateType"] = "RELATION", ["languageId"] = "csharp",
                        ["relationKind"] = "reads", ["from"] = callItem.callerKey, ["to"] = entityKey,
                        ["verificationState"] = "CONFIRMED", ["sourceAnchor"] = new JObject { ["file"] = file, ["line"] = line, ["column"] = column },
                        ["proof"] = "TRUSTED_EF_CORE_DBSET"
                    });
                }

                foreach (var invocation in callItem.methodDecl.DescendantNodes().OfType<InvocationExpressionSyntax>())
                {
                    var target = model.GetSymbolInfo(invocation).Symbol as IMethodSymbol;
                    INamedTypeSymbol entityType;
                    if (IsTrustedEfSetMethod(target, out entityType))
                    {
                        string entityKey = ensureEntityNode(entityType, "EF_CORE_ENTITY");
                        var span = invocation.GetLocation().GetLineSpan();
                        string file = NormalizeRelativePath(invocation.SyntaxTree.FilePath);
                        int line = span.StartLinePosition.Line + 1;
                        int column = span.StartLinePosition.Character;
                        if (entityKey == null)
                        {
                            rejections.Add(new JObject
                            {
                                ["candidateType"] = "RELATION", ["relationKind"] = "reads", ["from"] = callItem.callerKey,
                                ["reasonCode"] = "GENERIC_TYPE_ARGUMENT_UNRESOLVED",
                                ["sourceAnchor"] = new JObject { ["file"] = file, ["line"] = line, ["column"] = column }
                            });
                        }
                        else
                        {
                            string relationKey = SanitizeKey("reads:" + callItem.callerKey + ":" + entityKey + ":" + line + ":" + column);
                            if (!relationKeys.Contains(relationKey))
                            {
                                addRelation(new JObject
                                {
                                    ["candidateKey"] = relationKey, ["candidateType"] = "RELATION", ["languageId"] = "csharp",
                                    ["relationKind"] = "reads", ["from"] = callItem.callerKey, ["to"] = entityKey,
                                    ["verificationState"] = "CONFIRMED", ["sourceAnchor"] = new JObject { ["file"] = file, ["line"] = line, ["column"] = column },
                                    ["proof"] = "TRUSTED_EF_CORE_SET"
                                });
                            }
                        }
                    }

                    INamedTypeSymbol mappedEntityType;
                    if (!IsTrustedEfToTableMethod(target, out mappedEntityType)) continue;
                    var toTableSpan = invocation.GetLocation().GetLineSpan();
                    string toTableFile = NormalizeRelativePath(invocation.SyntaxTree.FilePath);
                    int toTableLine = toTableSpan.StartLinePosition.Line + 1;
                    int toTableColumn = toTableSpan.StartLinePosition.Character;
                    string toTableAnchor = toTableFile;
                    string toTableName = null;
                    string toTableSchema = null;
                    bool validToTable = invocation.ArgumentList.Arguments.Count >= 1 && invocation.ArgumentList.Arguments.Count <= 2 &&
                        TryGetConstantString(model, invocation.ArgumentList.Arguments[0], out toTableName);
                    if (validToTable && invocation.ArgumentList.Arguments.Count == 2)
                    {
                        validToTable = TryGetConstantString(model, invocation.ArgumentList.Arguments[1], out toTableSchema);
                    }
                    var toTableSourceAnchor = new JObject { ["file"] = toTableFile, ["line"] = toTableLine, ["column"] = toTableColumn };
                    if (!validToTable)
                    {
                        rejections.Add(new JObject
                        {
                            ["candidateType"] = "RELATION", ["relationKind"] = "maps_to", ["from"] = callItem.callerKey,
                            ["reasonCode"] = "ENTITY_TABLE_MAPPING_UNRESOLVED", ["sourceAnchor"] = toTableSourceAnchor
                        });
                        continue;
                    }
                    string entityKeyForTable = ensureEntityNode(mappedEntityType, "EF_CORE_ENTITY");
                    string mappedIdentity = string.IsNullOrEmpty(toTableSchema) ? toTableName : toTableSchema + "." + toTableName;
                    string mappedEntityIdentity = mappedEntityType.ToDisplayString();
                    if (entityKeyForTable == null)
                    {
                        rejections.Add(new JObject
                        {
                            ["candidateType"] = "RELATION", ["relationKind"] = "maps_to", ["from"] = callItem.callerKey,
                            ["reasonCode"] = "REPOSITORY_ENTITY_UNRESOLVED", ["sourceAnchor"] = toTableSourceAnchor
                        });
                        continue;
                    }
                    if (tableIdentityByEntityIdentity.TryGetValue(mappedEntityIdentity, out var existingIdentity))
                    {
                        if (existingIdentity != mappedIdentity)
                        {
                            rejections.Add(new JObject
                            {
                                ["candidateType"] = "RELATION", ["relationKind"] = "maps_to", ["from"] = entityKeyForTable,
                                ["reasonCode"] = "ENTITY_TABLE_MAPPING_UNRESOLVED", ["sourceAnchor"] = toTableSourceAnchor
                            });
                        }
                        continue;
                    }
                    string tableKey = SanitizeKey("table_ef:" + toTableFile + ":" + mappedEntityIdentity + ":" + mappedIdentity + ":" + toTableLine + ":" + toTableColumn);
                    nodes.Add(new JObject
                    {
                        ["candidateKey"] = tableKey, ["candidateType"] = "NODE", ["languageId"] = "csharp",
                        ["nodeKind"] = "data_table", ["name"] = mappedIdentity, ["canonicalSymbol"] = mappedIdentity,
                        ["sourceAnchor"] = toTableSourceAnchor, ["verificationState"] = "CONFIRMED",
                        ["metadata"] = new JObject
                        {
                            ["table"] = toTableName, ["schema"] = toTableSchema, ["authority"] = "EF_CORE_TOTABLE",
                            ["entityCanonical"] = mappedEntityIdentity
                        }
                    });
                    tableIdentityByEntityIdentity[mappedEntityIdentity] = mappedIdentity;
                    string mapKey = SanitizeKey("maps_to:" + entityKeyForTable + ":" + tableKey + ":" + toTableLine + ":" + toTableColumn);
                    addRelation(new JObject
                    {
                        ["candidateKey"] = mapKey, ["candidateType"] = "RELATION", ["languageId"] = "csharp",
                        ["relationKind"] = "maps_to", ["from"] = entityKeyForTable, ["to"] = tableKey,
                        ["verificationState"] = "CONFIRMED", ["sourceAnchor"] = toTableSourceAnchor,
                        ["proof"] = "TRUSTED_EF_CORE_TOTABLE",
                        ["metadata"] = new JObject { ["mappingFile"] = toTableAnchor }
                    });
                }
            }

            dataPhase.Dispose();
            // Never publish source claims from a file whose executable text lost bytes.
            var unsafeFiles = UnsafeDecodingFiles(filesToken);
            var unsafeNodeKeys = nodes.OfType<JObject>()
                .Where(node => unsafeFiles.Contains(NormalizeRelativePath((string)node["sourceAnchor"]?["file"])))
                .Select(node => (string)node["candidateKey"]).ToHashSet(StringComparer.Ordinal);
            foreach (var candidate in nodes.OfType<JObject>().Where(node => unsafeNodeKeys.Contains((string)node["candidateKey"]))
                .Concat(relations.OfType<JObject>().Where(relation =>
                    unsafeFiles.Contains(NormalizeRelativePath((string)relation["sourceAnchor"]?["file"])) ||
                    unsafeNodeKeys.Contains((string)relation["from"]) || unsafeNodeKeys.Contains((string)relation["to"]))).ToList())
            {
                candidate["reasonCode"] = "CSHARP_SOURCE_DECODING_UNVERIFIED";
                if ((string)candidate["candidateType"] == "NODE")
                {
                    candidate["kind"] = candidate["nodeKind"];
                    // Keep the selector method as a possible provider. Its route
                    // lost source bytes and must never become routing authority.
                    if ((string)candidate["nodeKind"] == "endpoint")
                        candidate["httpMethod"] = candidate["metadata"]?["httpMethod"]?.DeepClone();
                }
                candidate.Remove();
                rejections.Add(candidate);
            }
            perf.Count("NODES", nodes.Count);
            perf.Count("RELATIONS", relations.Count);
            perf.Count("REJECTIONS", rejections.Count);
            totalPhase.Dispose();

            var resultObj = new JObject();
            resultObj["nodes"] = nodes;
            resultObj["relations"] = relations;
            resultObj["rejections"] = rejections;
            // Diagnostics only: the worker removes this before the result reaches the
            // adapter, so it can never become evidence or analysis-cache identity.
            resultObj["performance"] = perf.ToJson();
            return resultObj;
        }

        static JObject VerifyNode(JObject claim, JArray filesToken)
        {
            string nodeKind = (string)claim["nodeKind"];
            string name = (string)claim["name"];
            string canonicalSymbol = (string)claim["canonicalSymbol"];
            var anchor = (JObject)claim["sourceAnchor"];
            if (anchor == null) return Reject();

            string anchorFile = NormalizeRelativePath((string)anchor["file"]);
            int anchorLine = (int)anchor["line"];
            int anchorCol = (int)anchor["column"];
            var claimMetadata = claim["metadata"] as JObject;

            if (nodeKind == "module")
            {
                if (anchorLine == 1 && anchorCol == 0 && name == anchorFile && canonicalSymbol == anchorFile)
                {
                    return Verified("module", (string)claim["candidateKey"]);
                }
                return Reject();
            }

            var fileEntry = filesToken.FirstOrDefault(f => NormalizeRelativePath((string)f["path"]) == anchorFile);
            if (fileEntry == null) return Reject();

            string content = (string)fileEntry["content"] ?? "";
            var tree = ParseSource(content, path: anchorFile);
            var comp = BuildCompilation(new[] { tree });
            var model = GetSemanticModel(comp, tree);
            var root = tree.GetRoot();

            if (nodeKind == "type")
            {
                foreach (var typeDecl in root.DescendantNodes().OfType<BaseTypeDeclarationSyntax>())
                {
                    var span = typeDecl.Identifier.GetLocation().GetLineSpan();
                    int l = span.StartLinePosition.Line + 1;
                    int c = span.StartLinePosition.Character;
                    if (l == anchorLine && c == anchorCol)
                    {
                        var sym = model.GetDeclaredSymbol(typeDecl);
                        if (sym != null && sym.Name == name && sym.ToDisplayString() == canonicalSymbol)
                        {
                            return Verified("type", (string)claim["candidateKey"]);
                        }
                    }
                }
                return Reject();
            }

            if (nodeKind == "callable")
            {
                foreach (var methodDecl in root.DescendantNodes().OfType<MethodDeclarationSyntax>())
                {
                    var span = methodDecl.Identifier.GetLocation().GetLineSpan();
                    int l = span.StartLinePosition.Line + 1;
                    int c = span.StartLinePosition.Character;
                    if (l == anchorLine && c == anchorCol)
                    {
                        var sym = model.GetDeclaredSymbol(methodDecl);
                        if (sym != null && sym.Name == name)
                        {
                            string expectedCanonical = sym.ContainingType.ToDisplayString() + "." + sym.Name;
                            if (canonicalSymbol == expectedCanonical)
                            {
                                return Verified("callable", (string)claim["candidateKey"]);
                            }
                        }
                    }
                }
                foreach (var ctorDecl in root.DescendantNodes().OfType<ConstructorDeclarationSyntax>())
                {
                    var span = ctorDecl.Identifier.GetLocation().GetLineSpan();
                    int l = span.StartLinePosition.Line + 1;
                    int c = span.StartLinePosition.Character;
                    if (l == anchorLine && c == anchorCol)
                    {
                        var sym = model.GetDeclaredSymbol(ctorDecl);
                        if (sym != null && name == "constructor")
                        {
                            string expectedCanonical = sym.ContainingType.ToDisplayString() + ".constructor";
                            if (canonicalSymbol == expectedCanonical)
                            {
                                return Verified("callable", (string)claim["candidateKey"]);
                            }
                        }
                    }
                }
                return Reject();
            }

            if (nodeKind == "member")
            {
                foreach (var propDecl in root.DescendantNodes().OfType<PropertyDeclarationSyntax>())
                {
                    var span = propDecl.Identifier.GetLocation().GetLineSpan();
                    int l = span.StartLinePosition.Line + 1;
                    int c = span.StartLinePosition.Character;
                    if (l == anchorLine && c == anchorCol)
                    {
                        var sym = model.GetDeclaredSymbol(propDecl);
                        if (sym != null && sym.Name == name)
                        {
                            string expectedCanonical = sym.ContainingType.ToDisplayString() + "." + sym.Name;
                            if (canonicalSymbol == expectedCanonical)
                            {
                                return Verified("member", (string)claim["candidateKey"]);
                            }
                        }
                    }
                }
                foreach (var fieldDecl in root.DescendantNodes().OfType<FieldDeclarationSyntax>())
                {
                    foreach (var v in fieldDecl.Declaration.Variables)
                    {
                        var span = v.Identifier.GetLocation().GetLineSpan();
                        int l = span.StartLinePosition.Line + 1;
                        int c = span.StartLinePosition.Character;
                        if (l == anchorLine && c == anchorCol)
                        {
                            var sym = model.GetDeclaredSymbol(v);
                            if (sym != null && sym.Name == name)
                            {
                                string expectedCanonical = sym.ContainingType.ToDisplayString() + "." + sym.Name;
                                if (canonicalSymbol == expectedCanonical)
                                {
                                    return Verified("member", (string)claim["candidateKey"]);
                                }
                            }
                        }
                    }
                }
                return Reject();
            }

            if (nodeKind == "data_entity" || nodeKind == "data_table")
            {
                if (nodeKind == "data_table" && (string)claimMetadata?["authority"] == "STATIC_SQL")
                {
                    foreach (var assignment in root.DescendantNodes().OfType<AssignmentExpressionSyntax>())
                    {
                        var span = assignment.GetLocation().GetLineSpan();
                        if (span.StartLinePosition.Line + 1 != anchorLine || span.StartLinePosition.Character != anchorCol) continue;
                        var property = model.GetSymbolInfo(assignment.Left).Symbol as IPropertySymbol;
                        var constant = model.GetConstantValue(assignment.Right);
                        string table;
                        string schema;
                        if (!IsTrustedCommandTextProperty(property) || !constant.HasValue || !(constant.Value is string) ||
                            !TryParseSingleStaticSqlTable((string)constant.Value, out table, out schema)) continue;
                        string identity = string.IsNullOrEmpty(schema) ? table : schema + "." + table;
                        if (name == identity && canonicalSymbol == identity &&
                            (string)claimMetadata?["table"] == table && (string)claimMetadata?["schema"] == schema &&
                            (string)claim["candidateKey"] == SanitizeKey("table_sql:" + anchorFile + ":" + identity + ":" + anchorLine + ":" + anchorCol))
                        {
                            return Verified("data_table", (string)claim["candidateKey"]);
                        }
                    }
                    return Reject();
                }
                if (nodeKind == "data_entity" && (string)claimMetadata?["authority"] == "EF_CORE_ENTITY")
                {
                    foreach (var typeDecl in root.DescendantNodes().OfType<TypeDeclarationSyntax>())
                    {
                        var type = model.GetDeclaredSymbol(typeDecl);
                        if (type == null) continue;
                        var span = typeDecl.Identifier.GetLocation().GetLineSpan();
                        if (span.StartLinePosition.Line + 1 != anchorLine || span.StartLinePosition.Character != anchorCol) continue;
                        if (type.Name == name && type.ToDisplayString() == canonicalSymbol &&
                            (string)claim["candidateKey"] == SanitizeKey("entity:" + anchorFile + ":" + canonicalSymbol))
                        {
                            return Verified("data_entity", (string)claim["candidateKey"]);
                        }
                    }
                    return Reject();
                }
                if (nodeKind == "data_table" && (string)claimMetadata?["authority"] == "EF_CORE_TOTABLE")
                {
                    var metadata = claim["metadata"] as JObject;
                    foreach (var invocation in root.DescendantNodes().OfType<InvocationExpressionSyntax>())
                    {
                        var span = invocation.GetLocation().GetLineSpan();
                        if (span.StartLinePosition.Line + 1 != anchorLine || span.StartLinePosition.Character != anchorCol) continue;
                        var method = model.GetSymbolInfo(invocation).Symbol as IMethodSymbol;
                        INamedTypeSymbol entityType;
                        if (!IsTrustedEfToTableMethod(method, out entityType)) continue;
                        string table;
                        string schema = null;
                        if (invocation.ArgumentList.Arguments.Count < 1 || invocation.ArgumentList.Arguments.Count > 2 ||
                            !TryGetConstantString(model, invocation.ArgumentList.Arguments[0], out table)) continue;
                        if (invocation.ArgumentList.Arguments.Count == 2 &&
                            !TryGetConstantString(model, invocation.ArgumentList.Arguments[1], out schema)) continue;
                        string identity = string.IsNullOrEmpty(schema) ? table : schema + "." + table;
                        string entityCanonical = entityType.ToDisplayString();
                        if (name == identity && canonicalSymbol == identity && (string)metadata?["table"] == table &&
                            (string)metadata?["schema"] == schema && (string)metadata?["entityCanonical"] == entityCanonical &&
                            (string)claim["candidateKey"] == SanitizeKey("table_ef:" + anchorFile + ":" + entityCanonical + ":" + identity + ":" + anchorLine + ":" + anchorCol))
                        {
                            return Verified("data_table", (string)claim["candidateKey"]);
                        }
                    }
                    return Reject();
                }
                foreach (var typeDecl in root.DescendantNodes().OfType<TypeDeclarationSyntax>())
                {
                    var type = model.GetDeclaredSymbol(typeDecl);
                    string table;
                    string schema;
                    AttributeData attribute;
                    if (!TryGetTableMapping(type, out table, out schema, out attribute)) continue;
                    string entityIdentity = type.ToDisplayString();
                    string tableIdentity = string.IsNullOrEmpty(schema) ? table : schema + "." + table;
                    if (nodeKind == "data_entity")
                    {
                        var span = typeDecl.Identifier.GetLocation().GetLineSpan();
                        if (span.StartLinePosition.Line + 1 == anchorLine && span.StartLinePosition.Character == anchorCol &&
                            name == type.Name && canonicalSymbol == entityIdentity &&
                            (string)claim["candidateKey"] == SanitizeKey("entity:" + anchorFile + ":" + entityIdentity))
                        {
                            return Verified("data_entity", (string)claim["candidateKey"]);
                        }
                    }
                    else
                    {
                        var span = attribute.ApplicationSyntaxReference.GetSyntax().GetLocation().GetLineSpan();
                        var metadata = claim["metadata"] as JObject;
                        if (span.StartLinePosition.Line + 1 == anchorLine && span.StartLinePosition.Character == anchorCol &&
                            name == tableIdentity && canonicalSymbol == tableIdentity && metadata != null &&
                            (string)metadata["table"] == table && (string)metadata["schema"] == schema &&
                            (string)claim["candidateKey"] == SanitizeKey("table:" + anchorFile + ":" + entityIdentity + ":" + tableIdentity))
                        {
                            return Verified("data_table", (string)claim["candidateKey"]);
                        }
                    }
                }
                return Reject();
            }

            if (nodeKind == "endpoint")
            {
                var meta = claim["metadata"] as JObject;
                if (meta == null) return Reject();
                string expectedMethod = (string)meta["httpMethod"];
                string expectedRoute = (string)meta["route"];

                if (string.IsNullOrEmpty(expectedMethod) || string.IsNullOrEmpty(expectedRoute))
                {
                    return Reject();
                }

                // BANK HOTFIX-015: rebuild the selector declared at the claimed anchor from
                // source with the shared route authority; the claimed key, method, route and
                // name are compared, never trusted. An unresolved selector (conventional route)
                // proves no route, whatever route the claim carries.
                foreach (var cls in root.DescendantNodes().OfType<ClassDeclarationSyntax>())
                {
                    var clsSym = model.GetDeclaredSymbol(cls);
                    if (clsSym == null) continue;

                    // CRITICAL: independently prove controller provenance before accepting endpoint
                    if (!IsProvenController(clsSym)) continue;

                    foreach (var m in cls.Members.OfType<MethodDeclarationSyntax>())
                    {
                        var mSym = model.GetDeclaredSymbol(m);
                        if (mSym == null) continue;

                        // CRITICAL: independently prove action method eligibility before accepting endpoint
                        if (!IsProvenActionMethod(mSym)) continue;

                        foreach (var selector in ResolveEndpointSelectors(clsSym, mSym, m.Identifier.GetLocation()))
                        {
                            var epSpan = selector.Anchor.GetLineSpan();
                            int epLine = epSpan.StartLinePosition.Line + 1;
                            int epCol = epSpan.StartLinePosition.Character;
                            if (epLine != anchorLine || epCol != anchorCol) continue;
                            if (selector.Route == null) return Reject(selector.ReasonCode);

                            string expectedName = selector.HttpMethod + " " + selector.Route;
                            if (selector.HttpMethod == expectedMethod &&
                                selector.Route == expectedRoute &&
                                name == expectedName &&
                                canonicalSymbol == expectedName &&
                                (string)claim["candidateKey"] == EndpointCandidateKey(anchorFile, selector.HttpMethod, selector.Route, epLine, epCol))
                            {
                                return Verified("endpoint", (string)claim["candidateKey"]);
                            }
                        }
                    }
                }
                return Reject();
            }

            return Reject();
        }

        static List<(string path, SyntaxTree tree)> ParseVerificationFiles(JArray filesToken)
        {
            var parsedFiles = new List<(string path, SyntaxTree tree)>();
            foreach (JObject fileObj in filesToken)
            {
                string p = NormalizeRelativePath((string)fileObj["path"]);
                string c = (string)fileObj["content"] ?? "";
                parsedFiles.Add((p, ParseSource(c, path: p)));
            }
            return parsedFiles;
        }

        // V12.3: one verifier-owned compilation set, loaded by `load_verification_files`
        // and referenced by `verify_relation` through the SHA-256 of the exact payload
        // (paths and contents in received order, length-prefixed UTF-8). The analyzer
        // never reads it; an unknown or different reference is a fail-closed rejection.
        sealed class VerificationSnapshot
        {
            public string Sha256;
            public JArray FilesToken;
            public List<(string path, SyntaxTree tree)> ParsedFiles;
            public HashSet<string> UnsafeDecodingFiles;
            public List<MetadataReference> PackageReferences;
            public string PackageClosureSha256;
            public string ReferenceAuthority;
            public JArray PackageReferenceInputs;
            public JObject ProjectCompilation;
            Dictionary<SyntaxTree, CSharpCompilation> _projectModels;
            CSharpCompilation _compilation;
            DispatchIndex _index;

            public CSharpCompilation Compilation
            {
                get
                {
                    if (_compilation == null) { _compilation = BuildCompilation(ParsedFiles.Select(f => f.tree)); _projectModels = s_projectModels; }
                    s_projectModels = _projectModels;
                    return _compilation;
                }
            }

            public DispatchIndex Index
            {
                get { return _index ?? (_index = new DispatchIndex(Compilation, ParsedFiles.Select(f => f.tree), new EnginePerformance())); }
            }
        }

        static VerificationSnapshot s_verificationSnapshot;

        static string VerificationFilesSha256(JArray filesToken)
        {
            using (var sha = SHA256.Create())
            {
                foreach (JObject fileObj in filesToken)
                {
                    foreach (var part in new[] { (string)fileObj["path"] ?? "", (string)fileObj["content"] ?? "" })
                    {
                        var bytes = Encoding.UTF8.GetBytes(part);
                        var prefix = Encoding.ASCII.GetBytes(bytes.Length.ToString(System.Globalization.CultureInfo.InvariantCulture) + ":");
                        sha.TransformBlock(prefix, 0, prefix.Length, null, 0);
                        sha.TransformBlock(bytes, 0, bytes.Length, null, 0);
                    }
                }
                sha.TransformFinalBlock(new byte[0], 0, 0);
                return string.Concat(sha.Hash.Select(b => b.ToString("x2")));
            }
        }

        static JObject LoadVerificationFiles(JArray filesToken)
        {
            s_verificationSnapshot = null;
            if (filesToken == null || filesToken.Count == 0) throw new InvalidOperationException("verification files missing");
            var parsedFiles = ParseVerificationFiles(filesToken);
            if (parsedFiles.Select(f => f.path).Distinct(StringComparer.Ordinal).Count() != parsedFiles.Count)
            {
                throw new InvalidOperationException("verification files contain a duplicate path");
            }
            var snapshot = new VerificationSnapshot
            {
                Sha256 = VerificationFilesSha256(filesToken),
                FilesToken = filesToken,
                ParsedFiles = parsedFiles,
                UnsafeDecodingFiles = UnsafeDecodingFiles(filesToken),
                PackageReferences = s_packageReferences,
                ReferenceAuthority = s_referenceAuthority,
                PackageReferenceInputs = s_projectCompilation == null ? s_packageReferenceInputs : new JArray(
                    ((JArray)s_projectCompilation["projects"]).OfType<JObject>().SelectMany(project => ((JArray)project["references"]).OfType<JObject>())
                    .GroupBy(reference => (string)reference["path"], StringComparer.Ordinal).Select(group => group.First().DeepClone())),
                ProjectCompilation = s_projectCompilation == null ? null : (JObject)s_projectCompilation.DeepClone(),
                PackageClosureSha256 = s_packageClosureSha256
            };
            s_verificationSnapshot = snapshot;
            return new JObject { ["loaded"] = true, ["filesSha256"] = snapshot.Sha256, ["fileCount"] = parsedFiles.Count };
        }

        static JObject VerifyRelation(JObject claim, JArray filesToken, VerificationSnapshot snapshot = null)
        {
            string relationKind = (string)claim["relationKind"];
            var endpoints = (JObject)claim["endpoints"];
            if (endpoints == null) return Reject();

            var fromEndpoint = (JObject)endpoints["from"];
            var toEndpoint = (JObject)endpoints["to"];
            if (fromEndpoint == null || toEndpoint == null) return Reject();
            var claimMetadata = claim["metadata"] as JObject;

            var exactEvidence = (claim["evidence"] as JArray)?.OfType<JObject>()
                .Where(item => (string)item["type"] == "EXACT_RELATION")
                .ToList();
            if (exactEvidence == null || exactEvidence.Count != 1) return Reject();
            var relationAnchor = exactEvidence[0]["sourceAnchor"] as JObject;
            if (relationAnchor == null) return Reject();
            string relationFile = NormalizeRelativePath((string)relationAnchor["file"]);
            int relationLine = (int)relationAnchor["line"];
            int relationCol = (int)relationAnchor["column"];

            if (relationKind == "contains")
            {
                // from: module or type, to: type, callable, or member
                string fromFile = NormalizeRelativePath((string)fromEndpoint["sourceAnchor"]?["file"]);
                string toFile = NormalizeRelativePath((string)toEndpoint["sourceAnchor"]?["file"]);
                if (relationFile != toFile ||
                    relationLine != (int)toEndpoint["sourceAnchor"]["line"] ||
                    relationCol != (int)toEndpoint["sourceAnchor"]["column"]) return Reject();
                if (fromFile != toFile) return Reject(); // Containment must be in same file

                string fromKind = (string)fromEndpoint["nodeKind"];
                string toKind = (string)toEndpoint["nodeKind"];

                if (fromKind == "module" && toKind == "type")
                {
                    // Module contains Type
                    return VerifiedRelation("contains", (string)claim["candidateKey"]);
                }

                if (fromKind == "type" && (toKind == "callable" || toKind == "member"))
                {
                    var fileEntry = filesToken.FirstOrDefault(f => NormalizeRelativePath((string)f["path"]) == fromFile);
                    if (fileEntry == null) return Reject();
                    string content = (string)fileEntry["content"] ?? "";
                    var tree = ParseSource(content, path: fromFile);
                    var root = tree.GetRoot();

                    int fromLine = (int)fromEndpoint["sourceAnchor"]["line"];
                    int fromCol = (int)fromEndpoint["sourceAnchor"]["column"];
                    int toLine = (int)toEndpoint["sourceAnchor"]["line"];
                    int toCol = (int)toEndpoint["sourceAnchor"]["column"];

                    // Find type AST node
                    BaseTypeDeclarationSyntax parentType = null;
                    foreach (var t in root.DescendantNodes().OfType<BaseTypeDeclarationSyntax>())
                    {
                        var s = t.Identifier.GetLocation().GetLineSpan();
                        if (s.StartLinePosition.Line + 1 == fromLine && s.StartLinePosition.Character == fromCol)
                        {
                            parentType = t;
                            break;
                        }
                    }
                    if (parentType == null) return Reject();

                    // Check that to node is strictly a descendant inside parentType
                    bool isContained = false;
                    if (parentType is TypeDeclarationSyntax parentWithMembers)
                    {
                        foreach (var member in parentWithMembers.Members)
                        {
                            if (member is MethodDeclarationSyntax m)
                            {
                                var s = m.Identifier.GetLocation().GetLineSpan();
                                if (s.StartLinePosition.Line + 1 == toLine && s.StartLinePosition.Character == toCol)
                                {
                                    isContained = true;
                                    break;
                                }
                            }
                            else if (member is ConstructorDeclarationSyntax c)
                            {
                                var s = c.Identifier.GetLocation().GetLineSpan();
                                if (s.StartLinePosition.Line + 1 == toLine && s.StartLinePosition.Character == toCol)
                                {
                                    isContained = true;
                                    break;
                                }
                            }
                            else if (member is PropertyDeclarationSyntax p)
                            {
                                var s = p.Identifier.GetLocation().GetLineSpan();
                                if (s.StartLinePosition.Line + 1 == toLine && s.StartLinePosition.Character == toCol)
                                {
                                    isContained = true;
                                    break;
                                }
                            }
                            else if (member is FieldDeclarationSyntax f)
                            {
                                foreach (var v in f.Declaration.Variables)
                                {
                                    var s = v.Identifier.GetLocation().GetLineSpan();
                                    if (s.StartLinePosition.Line + 1 == toLine && s.StartLinePosition.Character == toCol)
                                    {
                                        isContained = true;
                                        break;
                                    }
                                }
                                if (isContained) break;
                            }
                        }
                    }

                    if (isContained)
                    {
                        return VerifiedRelation("contains", (string)claim["candidateKey"]);
                    }
                }

                return Reject();
            }

            if (relationKind == "maps_to")
            {
                if ((string)fromEndpoint["nodeKind"] != "data_entity" || (string)toEndpoint["nodeKind"] != "data_table") return Reject();
                string entityFile = NormalizeRelativePath((string)fromEndpoint["sourceAnchor"]?["file"]);
                string tableFile = NormalizeRelativePath((string)toEndpoint["sourceAnchor"]?["file"]);
                if ((string)exactEvidence[0]["proof"] == "TRUSTED_EF_CORE_TOTABLE")
                {
                    if (relationFile != tableFile || (string)claimMetadata?["mappingFile"] != relationFile) return Reject();
                    var parsed = new List<(string path, SyntaxTree tree)>();
                    foreach (JObject file in filesToken)
                    {
                        string path = NormalizeRelativePath((string)file["path"]);
                        parsed.Add((path, ParseSource((string)file["content"] ?? "", path: path)));
                    }
                    var efCompilation = BuildCompilation(parsed.Select(file => file.tree));
                    var mapping = parsed.FirstOrDefault(file => file.path == relationFile);
                    if (mapping.tree == null) return Reject();
                    var mappingModel = GetSemanticModel(efCompilation, mapping.tree);
                    foreach (var invocation in mapping.tree.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>())
                    {
                        var span = invocation.GetLocation().GetLineSpan();
                        if (span.StartLinePosition.Line + 1 != relationLine || span.StartLinePosition.Character != relationCol) continue;
                        var method = mappingModel.GetSymbolInfo(invocation).Symbol as IMethodSymbol;
                        INamedTypeSymbol entityType;
                        if (!IsTrustedEfToTableMethod(method, out entityType)) continue;
                        string table;
                        string schema = null;
                        if (invocation.ArgumentList.Arguments.Count < 1 || invocation.ArgumentList.Arguments.Count > 2 ||
                            !TryGetConstantString(mappingModel, invocation.ArgumentList.Arguments[0], out table)) continue;
                        if (invocation.ArgumentList.Arguments.Count == 2 &&
                            !TryGetConstantString(mappingModel, invocation.ArgumentList.Arguments[1], out schema)) continue;
                        string identity = string.IsNullOrEmpty(schema) ? table : schema + "." + table;
                        if (entityType.ToDisplayString() != (string)fromEndpoint["canonicalSymbol"] ||
                            identity != (string)toEndpoint["canonicalSymbol"]) continue;
                        // Require the entity endpoint to resolve to an exact
                        // source declaration in the same compilation.
                        bool sourceEntity = parsed.Any(file => file.tree.GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>()
                            .Select(declaration => GetSemanticModel(efCompilation, file.tree).GetDeclaredSymbol(declaration))
                            .Any(symbol => symbol != null && symbol.ToDisplayString() == entityType.ToDisplayString()));
                        if (!sourceEntity) continue;
                        string expected = SanitizeKey("maps_to:" + (string)claim["from"] + ":" + (string)claim["to"] + ":" + relationLine + ":" + relationCol);
                        if ((string)claim["candidateKey"] == expected) return VerifiedRelation("maps_to", (string)claim["candidateKey"]);
                    }
                    return Reject();
                }
                if (entityFile != tableFile || relationFile != tableFile) return Reject();
                var fileEntry = filesToken.FirstOrDefault(file => NormalizeRelativePath((string)file["path"]) == entityFile);
                if (fileEntry == null) return Reject();
                var tree = ParseSource((string)fileEntry["content"] ?? "", path: entityFile);
                var compilation = BuildCompilation(new[] { tree });
                var semantic = GetSemanticModel(compilation, tree);
                foreach (var declaration in tree.GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>())
                {
                    var type = semantic.GetDeclaredSymbol(declaration);
                    string table;
                    string schema;
                    AttributeData attribute;
                    if (!TryGetTableMapping(type, out table, out schema, out attribute) ||
                        type.ToDisplayString() != (string)fromEndpoint["canonicalSymbol"]) continue;
                    string identity = string.IsNullOrEmpty(schema) ? table : schema + "." + table;
                    var span = attribute.ApplicationSyntaxReference.GetSyntax().GetLocation().GetLineSpan();
                    if (span.StartLinePosition.Line + 1 != relationLine || span.StartLinePosition.Character != relationCol ||
                        (string)toEndpoint["canonicalSymbol"] != identity) continue;
                    string expected = SanitizeKey("maps_to:" + (string)claim["from"] + ":" + (string)claim["to"] + ":" + relationLine + ":" + relationCol);
                    if ((string)claim["candidateKey"] == expected) return VerifiedRelation("maps_to", (string)claim["candidateKey"]);
                }
                return Reject();
            }

            if (relationKind == "reads")
            {
                if ((string)fromEndpoint["nodeKind"] != "callable" ||
                    ((string)toEndpoint["nodeKind"] != "data_entity" && (string)toEndpoint["nodeKind"] != "data_table")) return Reject();
                string callerFile = NormalizeRelativePath((string)fromEndpoint["sourceAnchor"]?["file"]);
                string entityFile = NormalizeRelativePath((string)toEndpoint["sourceAnchor"]?["file"]);
                var parsed = new List<(string path, SyntaxTree tree)>();
                foreach (JObject file in filesToken)
                {
                    string path = NormalizeRelativePath((string)file["path"]);
                    parsed.Add((path, ParseSource((string)file["content"] ?? "", path: path)));
                }
                var compilation = BuildCompilation(parsed.Select(file => file.tree));
                var caller = parsed.FirstOrDefault(file => file.path == callerFile);
                var entity = parsed.FirstOrDefault(file => file.path == entityFile);
                if (caller.tree == null || entity.tree == null) return Reject();
                var callerModel = GetSemanticModel(compilation, caller.tree);
                var entityModel = GetSemanticModel(compilation, entity.tree);
                IMethodSymbol callerSymbol = null;
                SyntaxNode callerSyntax = null;
                foreach (var method in caller.tree.GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>())
                {
                    var span = method.Identifier.GetLocation().GetLineSpan();
                    if (span.StartLinePosition.Line + 1 == (int)fromEndpoint["sourceAnchor"]["line"] &&
                        span.StartLinePosition.Character == (int)fromEndpoint["sourceAnchor"]["column"])
                    {
                        callerSyntax = method;
                        callerSymbol = callerModel.GetDeclaredSymbol(method);
                        break;
                    }
                }
                if (callerSyntax == null || callerSymbol == null) return Reject();
                string readsProof = (string)exactEvidence[0]["proof"];
                if (readsProof == "TRUSTED_EF_CORE_DBSET" || readsProof == "TRUSTED_EF_CORE_SET")
                {
                    if ((string)toEndpoint["nodeKind"] != "data_entity") return Reject();
                    INamedTypeSymbol efEntitySymbol = null;
                    foreach (var declaration in entity.tree.GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>())
                    {
                        var symbol = entityModel.GetDeclaredSymbol(declaration);
                        if (symbol != null && symbol.ToDisplayString() == (string)toEndpoint["canonicalSymbol"])
                        {
                            efEntitySymbol = symbol;
                            break;
                        }
                    }
                    if (efEntitySymbol == null) return Reject();
                    if (readsProof == "TRUSTED_EF_CORE_DBSET")
                    {
                        foreach (var memberAccess in callerSyntax.DescendantNodes().OfType<MemberAccessExpressionSyntax>())
                        {
                            var span = memberAccess.GetLocation().GetLineSpan();
                            if (NormalizeRelativePath(memberAccess.SyntaxTree.FilePath) != relationFile ||
                                span.StartLinePosition.Line + 1 != relationLine || span.StartLinePosition.Character != relationCol) continue;
                            var property = callerModel.GetSymbolInfo(memberAccess).Symbol as IPropertySymbol;
                            INamedTypeSymbol propertyEntity;
                            if (!IsTrustedDbSetType(property?.Type, out propertyEntity) ||
                                !SymbolEqualityComparer.Default.Equals(propertyEntity, efEntitySymbol)) continue;
                            string expected = SanitizeKey("reads:" + (string)claim["from"] + ":" + (string)claim["to"] + ":" + relationLine + ":" + relationCol);
                            if ((string)claim["candidateKey"] == expected) return VerifiedRelation("reads", (string)claim["candidateKey"]);
                        }
                    }
                    else
                    {
                        foreach (var invocation in callerSyntax.DescendantNodes().OfType<InvocationExpressionSyntax>())
                        {
                            var span = invocation.GetLocation().GetLineSpan();
                            if (NormalizeRelativePath(invocation.SyntaxTree.FilePath) != relationFile ||
                                span.StartLinePosition.Line + 1 != relationLine || span.StartLinePosition.Character != relationCol) continue;
                            var method = callerModel.GetSymbolInfo(invocation).Symbol as IMethodSymbol;
                            INamedTypeSymbol invocationEntity;
                            if (!IsTrustedEfSetMethod(method, out invocationEntity) ||
                                !SymbolEqualityComparer.Default.Equals(invocationEntity, efEntitySymbol)) continue;
                            string expected = SanitizeKey("reads:" + (string)claim["from"] + ":" + (string)claim["to"] + ":" + relationLine + ":" + relationCol);
                            if ((string)claim["candidateKey"] == expected) return VerifiedRelation("reads", (string)claim["candidateKey"]);
                        }
                    }
                    return Reject();
                }
                if ((string)toEndpoint["nodeKind"] == "data_table")
                {
                    foreach (var assignment in callerSyntax.DescendantNodes().OfType<AssignmentExpressionSyntax>())
                    {
                        var span = assignment.GetLocation().GetLineSpan();
                        if (NormalizeRelativePath(assignment.SyntaxTree.FilePath) != relationFile ||
                            span.StartLinePosition.Line + 1 != relationLine || span.StartLinePosition.Character != relationCol) continue;
                        var property = callerModel.GetSymbolInfo(assignment.Left).Symbol as IPropertySymbol;
                        var constant = callerModel.GetConstantValue(assignment.Right);
                        string table;
                        string schema;
                        if (!IsTrustedCommandTextProperty(property) || !constant.HasValue || !(constant.Value is string) ||
                            !TryParseSingleStaticSqlTable((string)constant.Value, out table, out schema)) continue;
                        string identity = string.IsNullOrEmpty(schema) ? table : schema + "." + table;
                        if ((string)toEndpoint["canonicalSymbol"] != identity) continue;
                        string expected = SanitizeKey("reads:" + (string)claim["from"] + ":" + (string)claim["to"] + ":" + relationLine + ":" + relationCol);
                        if ((string)claim["candidateKey"] == expected) return VerifiedRelation("reads", (string)claim["candidateKey"]);
                    }
                    return Reject();
                }
                // No other reads proof exists. In particular object construction
                // (`new Entity()`) is never Repository -> Entity evidence.
                return Reject();
            }

            if (relationKind == "routes_to")
            {
                // from: endpoint, to: callable
                if ((string)fromEndpoint["languageId"] != "csharp" ||
                    (string)toEndpoint["languageId"] != "csharp" ||
                    (string)fromEndpoint["nodeKind"] != "endpoint" ||
                    (string)toEndpoint["nodeKind"] != "callable" ||
                    (string)claim["from"] != (string)fromEndpoint["candidateKey"] ||
                    (string)claim["to"] != (string)toEndpoint["candidateKey"])
                {
                    return Reject();
                }

                string epFile = NormalizeRelativePath((string)fromEndpoint["sourceAnchor"]?["file"]);
                string callableFile = NormalizeRelativePath((string)toEndpoint["sourceAnchor"]?["file"]);
                if (epFile != callableFile) return Reject();

                int epLine = (int)fromEndpoint["sourceAnchor"]["line"];
                int epCol = (int)fromEndpoint["sourceAnchor"]["column"];
                if (relationFile != epFile || relationLine != epLine || relationCol != epCol) return Reject();
                int toLine = (int)toEndpoint["sourceAnchor"]["line"];
                int toCol = (int)toEndpoint["sourceAnchor"]["column"];
                string epName = (string)fromEndpoint["name"];
                // Endpoint metadata, when carried, must equal the rebuilt selector as well.
                var epMetadata = fromEndpoint["metadata"];
                if (epMetadata != null && epMetadata.Type != JTokenType.Object && epMetadata.Type != JTokenType.Null) return Reject();

                var fileEntry = filesToken.FirstOrDefault(f => NormalizeRelativePath((string)f["path"]) == epFile);
                if (fileEntry == null) return Reject();
                string content = (string)fileEntry["content"] ?? "";
                var tree = ParseSource(content, path: epFile);
                var comp = BuildCompilation(new[] { tree });
                var model = GetSemanticModel(comp, tree);
                var root = tree.GetRoot();

                // BANK HOTFIX-015: the endpoint selector is rebuilt only from the handler's own
                // declaration (exact callable anchor), so a sibling's selector can never pair
                // with this handler; the exact endpoint key is reconstructed, not trusted.
                foreach (var cls in root.DescendantNodes().OfType<ClassDeclarationSyntax>())
                {
                    var clsSym = model.GetDeclaredSymbol(cls);
                    if (clsSym == null) continue;

                    // CRITICAL: independently prove controller provenance before accepting routes_to
                    if (!IsProvenController(clsSym)) continue;

                    foreach (var m in cls.Members.OfType<MethodDeclarationSyntax>())
                    {
                        var mSpan = m.Identifier.GetLocation().GetLineSpan();
                        if (mSpan.StartLinePosition.Line + 1 != toLine || mSpan.StartLinePosition.Character != toCol)
                        {
                            continue;
                        }

                        var mSym = model.GetDeclaredSymbol(m);
                        if (mSym == null) continue;

                        // CRITICAL: independently prove action method eligibility before accepting routes_to
                        if (!IsProvenActionMethod(mSym)) continue;

                        foreach (var selector in ResolveEndpointSelectors(clsSym, mSym, m.Identifier.GetLocation()))
                        {
                            var epSpan = selector.Anchor.GetLineSpan();
                            int aLine = epSpan.StartLinePosition.Line + 1;
                            int aCol = epSpan.StartLinePosition.Character;
                            if (aLine != epLine || aCol != epCol) continue;
                            if (selector.Route == null) return Reject(selector.ReasonCode);

                            string expectedEndpointName = selector.HttpMethod + " " + selector.Route;
                            string expectedEndpointKey = EndpointCandidateKey(epFile, selector.HttpMethod, selector.Route, epLine, epCol);
                            string expectedCallableName = mSym.Name;
                            string expectedCallableCanonical = mSym.ContainingType.ToDisplayString() + "." + mSym.Name;
                            string expectedCallableKey = SanitizeKey("callable:" + callableFile + ":" +
                                mSym.ContainingType.ToDisplayString() + ":" + mSym.Name + ":" + toLine + ":" + toCol);
                            string expectedRelationKey = SanitizeKey("routes_to:" + expectedEndpointKey + ":" + expectedCallableKey);

                            if (epName != expectedEndpointName ||
                                (string)fromEndpoint["canonicalSymbol"] != expectedEndpointName ||
                                (string)fromEndpoint["candidateKey"] != expectedEndpointKey ||
                                (epMetadata is JObject carried &&
                                    ((string)carried["httpMethod"] != selector.HttpMethod || (string)carried["route"] != selector.Route)) ||
                                (string)toEndpoint["name"] != expectedCallableName ||
                                (string)toEndpoint["canonicalSymbol"] != expectedCallableCanonical ||
                                (string)toEndpoint["candidateKey"] != expectedCallableKey ||
                                (string)claim["candidateKey"] != expectedRelationKey)
                            {
                                continue;
                            }

                            return VerifiedRelation("routes_to", (string)claim["candidateKey"]);
                        }
                    }
                }

                return Reject();
            }

            if (relationKind == "calls")
            {
                // from: caller callable, to: target callable
                string expectedCallKey = SanitizeKey("calls:" + (string)claim["from"] + ":" +
                    (string)claim["to"] + ":" + relationLine + ":" + relationCol);
                if ((string)claim["candidateKey"] != expectedCallKey) return Reject("CALL_CANDIDATE_KEY_MISMATCH");

                string callerFile = NormalizeRelativePath((string)fromEndpoint["sourceAnchor"]?["file"]);
                int callerLine = (int)fromEndpoint["sourceAnchor"]["line"];
                int callerCol = (int)fromEndpoint["sourceAnchor"]["column"];

                string targetFile = NormalizeRelativePath((string)toEndpoint["sourceAnchor"]?["file"]);
                int targetLine = (int)toEndpoint["sourceAnchor"]["line"];
                int targetCol = (int)toEndpoint["sourceAnchor"]["column"];
                string targetName = (string)toEndpoint["name"];
                string targetCanonical = (string)toEndpoint["canonicalSymbol"];

                // V12.3: a verifier-loaded snapshot supplies the identical parsed trees,
                // compilation and dispatch index for every claim instead of re-parsing and
                // re-indexing the whole solution per request.
                List<(string path, SyntaxTree tree)> parsedFiles;
                CSharpCompilation comp;
                if (snapshot != null)
                {
                    parsedFiles = snapshot.ParsedFiles;
                    comp = snapshot.Compilation;
                }
                else
                {
                    parsedFiles = ParseVerificationFiles(filesToken);
                    comp = BuildCompilation(parsedFiles.Select(f => f.tree));
                }
                var callerEntry = parsedFiles.FirstOrDefault(f => f.path == callerFile);
                if (callerEntry.tree == null) return Reject("CALLER_SOURCE_NOT_IN_COMPILATION");

                var model = GetSemanticModel(comp, callerEntry.tree);
                var root = callerEntry.tree.GetRoot();

                // Find caller method
                SyntaxNode callerNode = null;
                foreach (var m in root.DescendantNodes().OfType<MethodDeclarationSyntax>())
                {
                    var s = m.Identifier.GetLocation().GetLineSpan();
                    if (s.StartLinePosition.Line + 1 == callerLine && s.StartLinePosition.Character == callerCol)
                    {
                        callerNode = m;
                        break;
                    }
                }
                if (callerNode == null)
                {
                    foreach (var c in root.DescendantNodes().OfType<ConstructorDeclarationSyntax>())
                    {
                        var s = c.Identifier.GetLocation().GetLineSpan();
                        if (s.StartLinePosition.Line + 1 == callerLine && s.StartLinePosition.Character == callerCol)
                        {
                            callerNode = c;
                            break;
                        }
                    }
                }
                if (callerNode == null) return Reject("CALLER_SYMBOL_UNRESOLVED");

                // Inspect invocations
                string callRejectionReason = "CALLSITE_ANCHOR_NOT_FOUND";
                foreach (var inv in callerNode.DescendantNodes().OfType<InvocationExpressionSyntax>())
                {
                    var invocationSpan = inv.GetLocation().GetLineSpan();
                    string invocationFile = NormalizeRelativePath(inv.SyntaxTree.FilePath);
                    int invocationLine = invocationSpan.StartLinePosition.Line + 1;
                    int invocationCol = invocationSpan.StartLinePosition.Character;
                    if (invocationFile != relationFile || invocationLine != relationLine || invocationCol != relationCol)
                    {
                        continue;
                    }

                    callRejectionReason = "CALLEE_SYMBOL_UNRESOLVED";
                    var symInfo = model.GetSymbolInfo(inv);
                    if (symInfo.Symbol == null || symInfo.CandidateReason != CandidateReason.None) continue;

                    var targetMethod = symInfo.Symbol as IMethodSymbol;
                    if (targetMethod == null) continue;

                    if (targetMethod.ContainingType?.TypeKind == TypeKind.Interface)
                    {
                        var interfaceDeclaration = targetMethod.DeclaringSyntaxReferences.FirstOrDefault();
                        if (interfaceDeclaration == null)
                        {
                            callRejectionReason = "INTERFACE_DECLARATION_UNRESOLVED";
                            continue;
                        }
                        string dispatchInterfaceFile = NormalizeRelativePath(interfaceDeclaration.SyntaxTree.FilePath);
                        string dispatchProof;
                        string dispatchRejection;
                        string dispatchAuthorityFile;
                        var dispatchIndex = snapshot != null ? snapshot.Index : new DispatchIndex(comp, parsedFiles.Select(file => file.tree), new EnginePerformance());
                        var resolvedTarget = dispatchIndex.ResolveInterfaceDispatch(model, inv,
                            targetMethod, out dispatchProof, out dispatchRejection, out dispatchAuthorityFile);
                        if (resolvedTarget == null)
                        {
                            callRejectionReason = dispatchRejection;
                            continue;
                        }
                        var relationMetadata = claim["metadata"] as JObject;
                        string claimedInterfaceFile = (string)relationMetadata?["dispatchInterfaceFile"];
                        string claimedAuthorityFile = (string)relationMetadata?["dispatchAuthorityFile"];
                        if (claimedInterfaceFile != dispatchInterfaceFile)
                        {
                            callRejectionReason = "INTERFACE_DECLARATION_AUTHORITY_MISMATCH";
                            continue;
                        }
                        if (dispatchProof == "AST_INTERFACE_DISPATCH_DI" && claimedAuthorityFile != dispatchAuthorityFile)
                        {
                            callRejectionReason = "DI_REGISTRATION_AUTHORITY_MISMATCH";
                            continue;
                        }
                        if (dispatchProof != "AST_INTERFACE_DISPATCH_DI" && claimedAuthorityFile != null)
                        {
                            callRejectionReason = "DI_REGISTRATION_AUTHORITY_UNEXPECTED";
                            continue;
                        }
                        targetMethod = resolvedTarget;
                    }

                    // Match against toEndpoint
                    callRejectionReason = "CALLEE_SOURCE_DECLARATION_NOT_FOUND";
                    var decl = targetMethod.DeclaringSyntaxReferences.FirstOrDefault();
                    if (decl == null) continue;

                    string declFile = NormalizeRelativePath(decl.SyntaxTree.FilePath);
                    var declSyntax = decl.GetSyntax();
                    var declaredTargetMethod = GetSemanticModel(comp, decl.SyntaxTree).GetDeclaredSymbol(declSyntax) as IMethodSymbol;
                    var identLoc = (declSyntax as MethodDeclarationSyntax)?.Identifier.GetLocation() 
                        ?? (declSyntax as ConstructorDeclarationSyntax)?.Identifier.GetLocation()
                        ?? declSyntax.GetLocation();
                    var declSpan = identLoc.GetLineSpan();
                    int declLine = declSpan.StartLinePosition.Line + 1;
                    int declCol = declSpan.StartLinePosition.Character;

                    callRejectionReason = "CALLEE_ENDPOINT_MISMATCH";
                    string declaredTargetName = declaredTargetMethod?.Name ?? targetMethod.Name;
                    if (declFile == targetFile && declLine == targetLine && declCol == targetCol && declaredTargetName == targetName)
                    {
                        var canonicalMethod = declaredTargetMethod ?? targetMethod;
                        string expectedCanonical = canonicalMethod.ContainingType.ToDisplayString() + "." + canonicalMethod.Name;
                        if (string.IsNullOrEmpty(targetCanonical) || targetCanonical == expectedCanonical || targetCanonical.StartsWith(expectedCanonical + "("))
                        {
                            return VerifiedRelation("calls", (string)claim["candidateKey"]);
                        }
                        callRejectionReason = "CALLEE_CANONICAL_SYMBOL_MISMATCH";
                    }
                }

                return Reject(callRejectionReason);
            }

            return Reject();
        }

        static JObject Verified(string nodeKind, string candidateKey)
        {
            var res = new JObject();
            res["verified"] = true;
            res["evidence"] = new JObject
            {
                ["verifier"] = "trace.csharp-semantic-verifier",
                ["nodeKind"] = nodeKind,
                ["established"] = candidateKey
            };
            return res;
        }

        static JObject VerifiedRelation(string relationKind, string candidateKey)
        {
            var res = new JObject();
            res["verified"] = true;
            res["evidence"] = new JObject
            {
                ["verifier"] = "trace.csharp-semantic-verifier",
                ["relationKind"] = relationKind,
                ["established"] = candidateKey
            };
            return res;
        }

        static JObject Reject()
        {
            var res = new JObject();
            res["verified"] = false;
            res["evidence"] = null;
            return res;
        }

        static JObject Reject(string reasonCode)
        {
            var res = Reject();
            res["reasonCode"] = reasonCode;
            return res;
        }
    }
}
