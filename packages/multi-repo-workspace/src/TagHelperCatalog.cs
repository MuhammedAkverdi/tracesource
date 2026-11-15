// Offline syntax/constant/ancestry extraction. Customer code is never executed.
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Newtonsoft.Json;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;

class TagHelperCatalog
{
    class Source { public string path; public string text; public string assembly; }
    class Binary { public string path; public string image; public string sha256; public string assembly; public string package; }
    class Request { public Source[] sources; public Binary[] binaries; public string referenceDir; public string facadeDir; public bool framework; public string[] conventions; public string razorCompiler; }
    static readonly string Target = "Microsoft.AspNetCore.Razor.TagHelpers.HtmlTargetElementAttribute";
    static readonly string Helper = "Microsoft.AspNetCore.Razor.TagHelpers.ITagHelper";
    static readonly string Raw = @"\b(?:HtmlString|MvcHtmlString|IHtmlContent|IHtmlString|HtmlContentBuilder|IHtmlContentBuilder|HtmlFormattableString|TagBuilder|TagHelper|ITagHelper|ITagHelperComponent|TagHelperComponent|HtmlTextWriter|ContentResult|IHtmlLocalizer|IViewLocalizer|HtmlLocalizer|ViewLocalizer|LocalizedHtmlString)\b|\bResponse\s*\.\s*(?:Write|WriteAsync|Output|OutputStream|Filter|Body)\b|text/html";
    static INamedTypeSymbol TargetSymbol, HelperSymbol;
    static HashSet<string> AmbiguousAssemblies = new HashSet<string>(StringComparer.Ordinal);
    static bool AmbiguousAncestry(INamedTypeSymbol type, string ownAssembly = null) {
        for (var current = type; current != null; current = current.BaseType) {
            if (current.ContainingAssembly?.Name != ownAssembly && AmbiguousAssemblies.Contains(current.ContainingAssembly?.Name ?? "")) return true;
            if (current.AllInterfaces.Any(i => i.ContainingAssembly?.Name != ownAssembly && AmbiguousAssemblies.Contains(i.ContainingAssembly?.Name ?? ""))) return true;
        }
        return false;
    }
    static bool Same(ITypeSymbol a, ITypeSymbol b) => a != null && b != null && SymbolEqualityComparer.Default.Equals(a,b);
    static bool IsHelper(INamedTypeSymbol type) => type.AllInterfaces.Any(i => Same(i,HelperSymbol));
    static bool Activation(INamedTypeSymbol type) => type.AllInterfaces.Any(i=>
        i.ToDisplayString().Contains("ITagHelperComponent") && (!IsHelper(type) || i.ToDisplayString().Contains("Manager")) ||
        i.ToDisplayString().Contains("ITagHelperActivator") || i.ToDisplayString().Contains("ITagHelperFactory") || i.ToDisplayString().Contains("ITagHelperInitializer"));
    static bool UnknownBase(INamedTypeSymbol type) {
        for (var current = type; current != null; current = current.BaseType)
            if (current.TypeKind == TypeKind.Error || current.Interfaces.Any(i => i.TypeKind == TypeKind.Error)) return true;
        return false;
    }
    static string Kebab(string name) {
        if (name.EndsWith("TagHelper", StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - 9);
        var output = new System.Text.StringBuilder();
        for (int i = 0; i < name.Length; i++) {
            char current = name[i];
            if (char.IsUpper(current) && i > 0 && (char.IsLower(name[i-1]) ||
                ((char.IsUpper(name[i-1]) || char.IsDigit(name[i-1])) && i+1 < name.Length && char.IsLower(name[i+1])))) output.Append('-');
            output.Append(char.ToLowerInvariant(current));
        }
        return output.ToString();
    }
    static object Descriptor(INamedTypeSymbol type, string file, bool unknown) {
        var rules = new List<object>();
        if (type.GetAttributes().Any(a => a.AttributeClass?.ToDisplayString() == Target && !Same(a.AttributeClass,TargetSymbol))) unknown = true;
        if (type.GetAttributes().Any(a => a.AttributeClass == null || a.AttributeClass.TypeKind == TypeKind.Error || a.AttributeConstructor == null)) unknown = true;
        // Inherited targeting is included as a conservative upper set.
        for (var current = type; current != null; current = current.BaseType) {
            foreach (var attr in current.GetAttributes().Where(a => Same(a.AttributeClass,TargetSymbol))) {
                if (attr.ConstructorArguments.Any(a => a.Kind == TypedConstantKind.Error) || attr.NamedArguments.Any(a => a.Value.Kind == TypedConstantKind.Error)) { unknown = true; continue; }
                string tag = attr.ConstructorArguments.Length == 0 ? "*" : attr.ConstructorArguments[0].Value as string;
                string attributes = "", parent = null; int structure = 0;
                foreach (var pair in attr.NamedArguments) {
                    if (pair.Key == "Attributes") attributes = pair.Value.Value as string;
                    else if (pair.Key == "ParentTag") parent = pair.Value.Value as string;
                    else if (pair.Key == "TagStructure" && pair.Value.Value is int number) structure = number;
                    else unknown = true;
                }
                if (tag == null || attributes == null || structure < 0 || structure > 2) unknown = true;
                rules.Add(new { tag = tag ?? "*", attributes = attributes ?? "", parentTag = parent, tagStructure = structure });
            }
        }
        // Roslyn GetAttributes() is declaration-only: a derived class without its
        // own targeting attribute still has its convention target. Ancestor rules
        // remain additional conservative possibilities, never replace that target.
        if (!type.GetAttributes().Any(a => Same(a.AttributeClass,TargetSymbol)))
            rules.Add(new { tag = unknown ? "*" : Kebab(type.Name), attributes = "", parentTag = (string)null, tagStructure = 0 });
        return new { type = type.ToDisplayString(), file, unknown, rules };
    }
    static IEnumerable<INamedTypeSymbol> Types(INamespaceSymbol ns) {
        foreach (var child in ns.GetNamespaceMembers()) foreach (var type in Types(child)) yield return type;
        foreach (var type in ns.GetTypeMembers()) foreach (var item in Nested(type)) yield return item;
    }
    static IEnumerable<INamedTypeSymbol> Nested(INamedTypeSymbol type) {
        yield return type;
        foreach (var child in type.GetTypeMembers()) foreach (var item in Nested(child)) yield return item;
    }
    static int Main() {
        try {
            Console.InputEncoding = new System.Text.UTF8Encoding(false, true);
            Console.OutputEncoding = new System.Text.UTF8Encoding(false, true);
            using var stdinReader = new StreamReader(Console.OpenStandardInput(), new System.Text.UTF8Encoding(false, true), false);
            var request = JsonConvert.DeserializeObject<Request>(stdinReader.ReadToEnd());
            if (request.conventions != null) {
                // Developer oracle only: execute the trusted local SDK convention,
                // never a customer type, build target or customer assembly.
                var assembly = System.Reflection.Assembly.LoadFrom(request.razorCompiler);
                var method = assembly.GetType("Microsoft.AspNetCore.Razor.Language.HtmlConventions").GetMethod("ToHtmlCase");
                var values = request.conventions.Select(n => (string)method.Invoke(null, new object[] { n })).ToArray();
                Console.Write(JsonConvert.SerializeObject(values)); return 0;
            }
            var refs = Directory.GetFiles(request.referenceDir, "*.dll").OrderBy(p => p, StringComparer.Ordinal).Select(p => MetadataReference.CreateFromFile(p)).ToArray();
            // The .NET facades are required for constants and interface ancestry.
            if (Directory.Exists(request.facadeDir)) refs = refs.Concat(Directory.GetFiles(request.facadeDir, "*.dll").Select(p => MetadataReference.CreateFromFile(p))).ToArray();
            var binaries = new List<(Binary input, PortableExecutableReference reference, object identity, bool moduleExecution, bool serviceActivation)>();
            foreach (var input in request.binaries ?? Array.Empty<Binary>()) {
                // Only pinned bytes are consumed. No Assembly.Load/customer code.
                var image = Convert.FromBase64String(input.image);
                var hash = Convert.ToHexString(SHA256.HashData(image)).ToLowerInvariant();
                if (hash != input.sha256) throw new InvalidDataException();
                using var stream = new MemoryStream(image, false);
                using var pe = new PEReader(stream);
                if (!pe.HasMetadata) throw new InvalidDataException();
                var metadata = pe.GetMetadataReader();
                if (!metadata.IsAssembly) throw new InvalidDataException();
                var definition = metadata.GetAssemblyDefinition();
                var name = metadata.GetString(definition.Name);
                if (input.package == null && (name != input.assembly || name.StartsWith("Microsoft.",StringComparison.Ordinal) || name.StartsWith("System.",StringComparison.Ordinal))) throw new InvalidDataException();
                if (input.package != null && (string.IsNullOrEmpty(name) || refs.Any(r => Path.GetFileNameWithoutExtension(r.FilePath) == name))) throw new InvalidDataException();
                input.assembly = name;
                var key = metadata.GetBlobBytes(definition.PublicKey);
                var token = key.Length == 0 ? null : Convert.ToHexString(SHA1.HashData(key).TakeLast(8).Reverse().ToArray()).ToLowerInvariant();
                var reference = MetadataReference.CreateFromImage(System.Collections.Immutable.ImmutableArray.CreateRange(image), filePath:input.path);
                bool moduleExecution = metadata.TypeDefinitions.Select(h=>metadata.GetTypeDefinition(h))
                    .Any(t=>metadata.GetString(t.Name)=="<Module>" && t.GetMethods().Any());
                bool serviceActivation = metadata.MemberReferences.Select(h=>metadata.GetMemberReference(h))
                    .Any(m=>metadata.GetString(m.Name)=="AddTagHelpersAsServices") ||
                    metadata.TypeReferences.Select(h=>metadata.GetTypeReference(h)).Any(t=>new[] {
                        "ITagHelperActivator", "ITagHelperFactory", "ITagHelperInitializer`1", "ITagHelperComponentManager", "ServiceBasedTagHelperActivator"
                    }.Contains(metadata.GetString(t.Name)) ||
                    metadata.GetString(t.Namespace).StartsWith("System.Reflection",StringComparison.Ordinal) ||
                    metadata.GetString(t.Namespace).StartsWith("System.Runtime.Loader",StringComparison.Ordinal) ||
                    metadata.GetString(t.Namespace)=="System" && new[] { "Type", "Activator" }.Contains(metadata.GetString(t.Name)));
                binaries.Add((input, reference, new { assembly=name, version=definition.Version.ToString(), culture=metadata.GetString(definition.Culture), publicKeyToken=token,
                    mvid=metadata.GetGuid(metadata.GetModuleDefinition().Mvid).ToString(), sha256=hash },moduleExecution,serviceActivation));
            }
            // Ref/lib/alternative-runtime images of one package may share an
            // assembly identity. Inspect each against its own metadata and the
            // other assembly dependencies; never infer runtime helper absence
            // from its compile reference image.
            var baseRefs = refs;
            AmbiguousAssemblies = binaries.GroupBy(b=>b.input.assembly)
                .Where(g=>g.Select(b=>b.input.sha256).Distinct().Count()>1)
                .Select(g=>g.Key).ToHashSet(StringComparer.Ordinal);
            refs = refs.Concat(binaries.GroupBy(b=>b.input.assembly).Select(g=>g.First().reference)).ToArray();
            var trees = (request.sources ?? Array.Empty<Source>()).Select(s => CSharpSyntaxTree.ParseText(s.text, path: s.path)).ToArray();
            var compilation = CSharpCompilation.Create("TraceTagHelperProbe", trees, refs, new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
            var razor = refs.Where(r => Path.GetFileName(r.FilePath) == "Microsoft.AspNetCore.Razor.dll")
                .Select(r => compilation.GetAssemblyOrModuleSymbol(r) as IAssemblySymbol).Single();
            TargetSymbol = razor.GetTypeByMetadataName(Target);
            HelperSymbol = razor.GetTypeByMetadataName(Helper);
            if (TargetSymbol == null || HelperSymbol == null) throw new InvalidDataException();
            if (request.framework) {
                var assembly = compilation.GetTypeByMetadataName("Microsoft.AspNetCore.Mvc.TagHelpers.AnchorTagHelper")?.ContainingAssembly;
                if (assembly == null) return 2;
                var descriptors = Types(assembly.GlobalNamespace).Where(t => t.DeclaredAccessibility == Accessibility.Public && !t.IsAbstract && IsHelper(t))
                    .OrderBy(t => t.ToDisplayString(), StringComparer.Ordinal).Select(t => Descriptor(t, null, false)).ToArray();
                Console.Write(JsonConvert.SerializeObject(new { assembly = assembly.Name, descriptors })); return 0;
            }
            var result = new List<object>(); var scoped = new List<object>(); var uncertain = new HashSet<string>(StringComparer.Ordinal);
            var ambiguous = new HashSet<string>(new[] { "CS0101", "CS0102", "CS0104", "CS0111", "CS0121", "CS0229", "CS0260", "CS0433" }, StringComparer.Ordinal);
            foreach (var diagnostic in compilation.GetDeclarationDiagnostics().Where(d => ambiguous.Contains(d.Id))) {
                var affected = request.sources.FirstOrDefault(s => s.path == diagnostic.Location.SourceTree?.FilePath);
                if (affected != null) uncertain.Add(affected.assembly);
            }
            for (int index = 0; index < trees.Length; index++) {
                var tree = trees[index]; var source = request.sources[index]; var root = tree.GetRoot(); var model = compilation.GetSemanticModel(tree);
                // Unselected preprocessor branches and invalid syntax cannot prove closure.
                if (tree.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error) || root.DescendantTrivia(descendIntoTrivia: true).Any(t => t.IsKind(SyntaxKind.IfDirectiveTrivia) || t.IsKind(SyntaxKind.DefineDirectiveTrivia))) uncertain.Add(source.assembly);
                var spans = new List<Microsoft.CodeAnalysis.Text.TextSpan>();
                foreach (var node in root.DescendantNodes().OfType<TypeDeclarationSyntax>()) {
                    var type = model.GetDeclaredSymbol(node) as INamedTypeSymbol;
                    if (type == null) { uncertain.Add(source.assembly); continue; }
                    if (type.IsAbstract || type.DeclaredAccessibility != Accessibility.Public) continue;
                    bool helper = IsHelper(type), unknown = UnknownBase(type) || AmbiguousAncestry(type);
                    if (unknown) uncertain.Add(source.assembly);
                    if (!helper && !unknown) continue;
                    // A public class with unresolved ancestry might implement ITagHelper.
                    result.Add(new { assembly = source.assembly, descriptor = Descriptor(type, source.path, unknown) });
                    if (helper && !unknown) spans.Add(node.FullSpan);
                }
                var remainder = source.text.ToCharArray();
                foreach (var span in spans) for (int i = span.Start; i < span.End; i++) remainder[i] = ' ';
                // Only a complete tag-helper class can be moved from a raw global guard
                // to its invocation emitter. Other raw producers retain the global veto.
                bool raw = System.Text.RegularExpressions.Regex.IsMatch(new string(remainder), Raw);
                var nonHelperRaw = Raw.Replace("|TagHelper|ITagHelper|", "|");
                raw |= System.Text.RegularExpressions.Regex.IsMatch(source.text, nonHelperRaw);
                // ValueText observes escaped C# identifiers; comments and string
                // literals are not registrations. Unsupported preprocessor syntax
                // already makes the source assembly uncertain above.
                bool activationUnknown = root.DescendantTokens().Any(t => t.IsKind(SyntaxKind.IdentifierToken) && new[] {
                    "ITagHelperFactory", "ITagHelperActivator", "ITagHelperInitializer", "ITagHelperComponentManager",
                    "AddTagHelpersAsServices", "ServiceBasedTagHelperActivator"
                }.Contains(t.ValueText));
                scoped.Add(new { file = source.path, rawGuard = raw, helperOnly = spans.Count > 0 && !raw, activationUnknown });
            }
            var external = new List<object>();
            foreach (var binary in binaries) {
                var binaryRefs = baseRefs.Concat(binaries.Where(b=>b.input.assembly!=binary.input.assembly)
                    .GroupBy(b=>b.input.assembly).Select(g=>g.First().reference)).Append(binary.reference);
                var binaryCompilation = CSharpCompilation.Create("TraceBinaryProbe", references:binaryRefs,
                    options:new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
                TargetSymbol = binaryCompilation.GetTypeByMetadataName(Target);
                HelperSymbol = binaryCompilation.GetTypeByMetadataName(Helper);
                if (TargetSymbol == null || HelperSymbol == null) throw new InvalidDataException();
                var assembly = binaryCompilation.GetAssemblyOrModuleSymbol(binary.reference) as IAssemblySymbol;
                if (assembly == null) throw new InvalidDataException();
                // Roslyn's synthetic <Module> symbol has unresolved ancestry;
                // actual global methods/.cctor are checked in PE tables above.
                var allTypes = Types(assembly.GlobalNamespace).Where(t=>t.Name!="<Module>").ToArray();
                var types = allTypes.Where(t=>t.DeclaredAccessibility==Accessibility.Public && !t.IsAbstract).ToArray();
                var descriptors = types.Where(t=>IsHelper(t)||UnknownBase(t)).Select(t=>Descriptor(t,binary.input.path,UnknownBase(t))).ToArray();
                bool ambiguousAncestry = allTypes.Any(t=>AmbiguousAncestry(t,binary.input.assembly));
                bool opaque = binary.moduleExecution || ambiguousAncestry || allTypes.Any(t=>UnknownBase(t) || Activation(t) ||
                    t.GetMembers().OfType<IMethodSymbol>().Any(m=>m.GetAttributes().Any(a=>a.AttributeClass?.ToDisplayString()=="System.Runtime.CompilerServices.ModuleInitializerAttribute")));
                external.Add(new { path=binary.input.path, assembly=binary.input.assembly, identity=binary.identity, activationUnknown=binary.serviceActivation || allTypes.Any(Activation), unknown=opaque || descriptors.Any(d => (bool)d.GetType().GetProperty("unknown").GetValue(d)), descriptors,
                    closureReasons = new[] { binary.moduleExecution ? "MODULE_EXECUTION_UNVERIFIED" : null,
                        ambiguousAncestry ? "AMBIGUOUS_EXTERNAL_ANCESTRY" : null,
                        allTypes.Any(UnknownBase) ? "INDETERMINATE_EXTERNAL_BASE" : null,
                        allTypes.Any(Activation) ? "TAG_HELPER_ACTIVATION_UNVERIFIED" : null,
                        allTypes.Any(t=>t.GetMembers().OfType<IMethodSymbol>().Any(m=>m.GetAttributes().Any(a=>a.AttributeClass?.ToDisplayString()=="System.Runtime.CompilerServices.ModuleInitializerAttribute"))) ? "MODULE_INITIALIZER_UNVERIFIED" : null
                    }.Where(s=>s!=null).ToArray() });
            }
            Console.Write(JsonConvert.SerializeObject(new { descriptors = result, files = scoped, external, uncertain = uncertain.OrderBy(s => s, StringComparer.Ordinal).ToArray() }));
            return 0;
        } catch (System.Text.DecoderFallbackException) { Console.Error.Write("TAG_HELPER_INPUT_ENCODING_UNVERIFIED"); return 2; }
        catch { Console.Error.Write("TAG_HELPER_CATALOG_UNAVAILABLE"); return 2; }
    }
}
