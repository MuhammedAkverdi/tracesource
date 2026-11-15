using System;
using System.IO;
using System.Linq;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;
using Newtonsoft.Json.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

// Reads PE metadata only. Customer analyzer assemblies are never loaded/executed.
class AnalyzerMetadata
{
    static string TypeName(MetadataReader reader, EntityHandle handle)
    {
        if (handle.Kind == HandleKind.TypeReference) {
            var type = reader.GetTypeReference((TypeReferenceHandle)handle);
            return reader.GetString(type.Namespace) + "." + reader.GetString(type.Name);
        }
        if (handle.Kind == HandleKind.TypeDefinition) {
            var type = reader.GetTypeDefinition((TypeDefinitionHandle)handle);
            return reader.GetString(type.Namespace) + "." + reader.GetString(type.Name);
        }
        // Generic interface/base metadata cannot establish absence of generators.
        throw new BadImageFormatException();
    }

    static JObject Inspect(string path)
    {
        var bytes = File.ReadAllBytes(path);
        using var pe = new PEReader(new MemoryStream(bytes));
        var reader = pe.GetMetadataReader();
        var generators = new JArray();
        foreach (var handle in reader.TypeDefinitions) {
            var type = reader.GetTypeDefinition(handle);
            bool generator = false;
            foreach (var attributeHandle in type.GetCustomAttributes()) {
                var constructor = reader.GetCustomAttribute(attributeHandle).Constructor;
                EntityHandle owner;
                if (constructor.Kind == HandleKind.MemberReference)
                    owner = reader.GetMemberReference((MemberReferenceHandle)constructor).Parent;
                else if (constructor.Kind == HandleKind.MethodDefinition)
                    owner = reader.GetMethodDefinition((MethodDefinitionHandle)constructor).GetDeclaringType();
                else throw new BadImageFormatException();
                if (TypeName(reader, owner) == "Microsoft.CodeAnalysis.GeneratorAttribute") generator = true;
            }
            // Inspect all declared interfaces, including un-attributed generators.
            foreach (var ifaceHandle in type.GetInterfaceImplementations()) {
                var iface = reader.GetInterfaceImplementation(ifaceHandle).Interface;
                if (iface.Kind == HandleKind.TypeSpecification) continue;
                var name = TypeName(reader, iface);
                if (name == "Microsoft.CodeAnalysis.ISourceGenerator" || name == "Microsoft.CodeAnalysis.IIncrementalGenerator") generator = true;
            }
            if (generator) generators.Add(TypeName(reader, handle));
        }
        // Roslyn discovers generators by GeneratorAttribute. Any interface-only
        // implementation is conservatively treated as a generator as well.
        return new JObject { ["sha256"] = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant(), ["generators"] = generators };
    }

    static JArray Attributes(JArray files, JObject options)
    {
        var result = new JArray();
        var defines = ((JArray)options["defines"]).Select(p => (string)p);
        var parse = new CSharpParseOptions(LanguageVersion.Preview, preprocessorSymbols: defines);
        System.Text.Encoding.RegisterProvider(System.Text.CodePagesEncodingProvider.Instance);
        var encoding = options["codePage"]?.Type == JTokenType.Integer
            ? System.Text.Encoding.GetEncoding((int)options["codePage"]) : System.Text.Encoding.UTF8;
        var roots = files.Select(file => {
            var tree = CSharpSyntaxTree.ParseText(File.ReadAllText((string)file, encoding), parse);
            if (tree.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error)) result.Add("ATTRIBUTE_SYNTAX_UNPROVEN");
            return tree.GetRoot();
        }).ToArray();
        var aliases = roots.SelectMany(root => root.DescendantNodes().OfType<UsingDirectiveSyntax>())
            .Where(u => u.Alias != null).Select(u => u.Alias.Name.Identifier.ValueText).ToHashSet();
        foreach (var root in roots) {
            // Alias resolution is intentionally conservative: an attribute using
            // any alias needs semantic authority, even when the target looks inert.
            foreach (var attribute in root.DescendantNodes().OfType<AttributeSyntax>()) {
                var names = attribute.Name.DescendantNodesAndSelf().OfType<IdentifierNameSyntax>()
                    .Select(n => n.Identifier.ValueText).ToArray();
                foreach (var name in names) result.Add(name);
                if (names.Any(aliases.Contains)) result.Add("ALIAS_ATTRIBUTE_UNPROVEN");
            }
        }
        return result;
    }

    static int Main()
    {
        Console.InputEncoding = new System.Text.UTF8Encoding(false);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        try {
            var request = JObject.Parse(Console.In.ReadToEnd());
            if (request["projects"] is JArray graph) {
                Console.WriteLine(Generate(graph, (string)request["root"]).ToString(Newtonsoft.Json.Formatting.None));
                return 0;
            }
            var analyzers = new JArray(((JArray)request["analyzers"]).Select(p => Inspect((string)p)));
            Console.WriteLine(new JObject { ["analyzers"] = analyzers, ["attributes"] = Attributes((JArray)request["sources"], (JObject)request["options"]) }.ToString(Newtonsoft.Json.Formatting.None));
            return 0;
        } catch { Console.WriteLine("ANALYZER_METADATA_UNPROVEN"); return 1; }
    }

    static JObject Generate(JArray graph, string root)
    {
        System.Text.Encoding.RegisterProvider(System.Text.CodePagesEncodingProvider.Instance);
        var inputs = graph.OfType<JObject>().ToDictionary(p => (string)p["project"]);
        var built = new System.Collections.Generic.Dictionary<string, CSharpCompilation>();
        var active = new System.Collections.Generic.HashSet<string>();
        var outputs = new JObject();
        Func<string, CSharpCompilation> build = null;
        build = project => {
            if (built.TryGetValue(project, out var previous)) return previous;
            if (!inputs.TryGetValue(project, out var input) || !active.Add(project)) throw new Exception();
            var context = (JObject)input["parseOptions"];
            var options = SdkRegexGeneration.Options(input);
            var parse = options.ParseOptions;
            var encoding = context["codePage"]?.Type == JTokenType.Integer
                ? System.Text.Encoding.GetEncoding((int)context["codePage"]) : System.Text.Encoding.UTF8;
            var trees = ((JArray)input["files"]).Values<string>().Select(path =>
                CSharpSyntaxTree.ParseText(File.ReadAllText(Path.Combine(root, path), encoding), parse, path)).ToList();
            trees.AddRange(((JArray)input["globalUsings"]).OfType<JObject>().Select(file =>
                CSharpSyntaxTree.ParseText((string)file["content"], parse, (string)file["path"])));
            var references = new System.Collections.Generic.List<MetadataReference>();
            foreach (var reference in ((JArray)input["references"]).OfType<JObject>()) {
                var bytes = File.ReadAllBytes((string)reference["path"]);
                if (SdkRegexGeneration.Sha(bytes) != (string)reference["sha256"]) throw new Exception();
                references.Add(MetadataReference.CreateFromImage(bytes));
            }
            foreach (var dependency in ((JArray)input["projectReferences"]).Values<string>()) references.Add(build(dependency).ToMetadataReference());
            var compilation = CSharpCompilation.Create((string)input["assemblyName"], trees, references, options.CompilationOptions);
            compilation = SdkRegexGeneration.Run(compilation, input["sdkRegexGenerator"] as JObject, parse, out var sources);
            outputs[project] = sources;
            active.Remove(project); built[project] = compilation; return compilation;
        };
        foreach (var project in inputs.Keys) build(project);
        return new JObject { ["generatedSources"] = outputs };
    }
}
