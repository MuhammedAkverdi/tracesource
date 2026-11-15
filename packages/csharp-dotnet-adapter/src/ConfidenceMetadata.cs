// Offline metadata inspection only: never Assembly.Load or execute input code.
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Newtonsoft.Json;

class ConfidenceMetadata
{
    class Binary { public string file; public string image; public string pdbImage; public string expectedName; public string[] expectedVersions; public bool semanticOnly; }
    class Request { public Binary[] binaries; public string[] references; public bool componentInspection; }
    static string TypeName(ITypeSymbol t) => t?.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat);
    static IEnumerable<INamedTypeSymbol> Types(INamespaceOrTypeSymbol root) {
        foreach (var item in root.GetMembers()) {
            if (item is INamedTypeSymbol type) { yield return type; foreach (var nested in Types(type)) yield return nested; }
            else if (item is INamespaceSymbol ns) foreach (var child in Types(ns)) yield return child;
        }
    }
    static bool Inherits(INamedTypeSymbol type, string name) {
        var seen = new HashSet<INamedTypeSymbol>(SymbolEqualityComparer.Default);
        for (var current = type; current != null && seen.Add(current); current = current.BaseType)
            if (TypeName(current) == name) return true;
        return false;
    }
    static string StringConstant(TypedConstant c) => c.Kind == TypedConstantKind.Array ? null : c.Value as string;
    static bool FrameworkMvc(INamedTypeSymbol type) {
        for (var t = type; t != null; t = t.BaseType) {
            if (TypeName(t) == "Microsoft.AspNetCore.Mvc.ViewComponent" &&
                string.Concat(t.ContainingAssembly.Identity.PublicKeyToken.Select(b => b.ToString("x2"))) == "adb9793829ddae60") return true;
        }
        return type.GetAttributes().Any(a => a.AttributeClass?.ToDisplayString() == "Microsoft.AspNetCore.Mvc.ViewComponentAttribute" &&
            string.Concat(a.AttributeClass.ContainingAssembly.Identity.PublicKeyToken.Select(b => b.ToString("x2"))) == "adb9793829ddae60");
    }
    static object[] Attributes(ISymbol symbol, bool component = false) => symbol.GetAttributes()
        .Where(a => !component || a.AttributeClass?.Name.Replace("Attribute", "") != "ViewComponent" ||
            a.AttributeClass.ToDisplayString() == "Microsoft.AspNetCore.Mvc.ViewComponentAttribute" &&
            string.Concat(a.AttributeClass.ContainingAssembly.Identity.PublicKeyToken.Select(b => b.ToString("x2"))) == "adb9793829ddae60")
        .Select(a => (object)new {
        name = a.AttributeClass?.Name.Replace("Attribute", ""),
        value = StringConstant(a.ConstructorArguments.FirstOrDefault()),
        hasArguments = a.ConstructorArguments.Length > 0, line = (int?)null,
        arguments = a.ConstructorArguments.Select(StringConstant).ToArray(),
        named = a.NamedArguments.ToDictionary(p => p.Key, p => StringConstant(p.Value))
    }).ToArray();
    static void Main() {
        Console.InputEncoding = new System.Text.UTF8Encoding(false);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        var request = JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());
        var references = new List<MetadataReference>();
        var imageReferences = new Dictionary<string, PortableExecutableReference>(StringComparer.Ordinal);
        foreach (var binary in request.binaries) {
            try {
                if (!imageReferences.ContainsKey(binary.image)) {
                    var imageReference = MetadataReference.CreateFromImage(Convert.FromBase64String(binary.image), filePath:binary.file);
                    imageReferences.Add(binary.image,imageReference); references.Add(imageReference);
                }
            } catch (BadImageFormatException) { }
        }
        foreach (var file in request.references.Distinct()) {
            try { references.Add(MetadataReference.CreateFromFile(file)); } catch (BadImageFormatException) { }
        }
        var compilation = CSharpCompilation.Create("MetadataInspection", references: references);
        var types = new List<object>(); var warnings = new List<object>(); var assemblies = new List<object>(); var rejectedFiles = new List<string>();
        foreach (var binary in request.binaries) {
            try {
                using var stream = new MemoryStream(Convert.FromBase64String(binary.image));
                using var pe = new PEReader(stream);
                if (!pe.HasMetadata) throw new BadImageFormatException();
                var reader = pe.GetMetadataReader();
                var assemblyName = reader.GetString(reader.GetAssemblyDefinition().Name);
                var assemblyVersion = reader.GetAssemblyDefinition().Version.ToString();
                if (binary.expectedName != null && (!string.Equals(binary.expectedName, assemblyName, StringComparison.OrdinalIgnoreCase) ||
                    binary.expectedVersions == null || !binary.expectedVersions.Contains(assemblyVersion))) {
                    rejectedFiles.Add(binary.file); warnings.Add(new { code = "CONF_MAP_BIN_IDENTITY_MISMATCH", file = binary.file }); continue;
                }
                var reference = imageReferences.TryGetValue(binary.image, out var inputReference) ? inputReference : null;
                var assembly = compilation.GetAssemblyOrModuleSymbol(reference) as IAssemblySymbol;
                // The optional R55 inventory must inspect this exact image even
                // when Roslyn unified another input/reference-pack version.
                // Legacy catalog resolution keeps its original reference universe.
                if (assembly == null && request.componentInspection) {
                    var focused = references.Where(r => r == reference || !string.Equals(Path.GetFileNameWithoutExtension(r.Display), assemblyName, StringComparison.OrdinalIgnoreCase));
                    assembly = CSharpCompilation.Create("ComponentInspection", references:focused).GetAssemblyOrModuleSymbol(reference) as IAssemblySymbol;
                }
                if (assembly == null) throw new BadImageFormatException();
                // A sidecar PDB must match the PE CodeView identity. No source
                // document is opened, downloaded or trusted as source text.
                var points = new Dictionary<string, int>();
                MetadataReaderProvider provider = null;
                try {
                    var debug = pe.ReadDebugDirectory();
                    var embedded = debug.FirstOrDefault(e => e.Type == DebugDirectoryEntryType.EmbeddedPortablePdb);
                    if (embedded.Type == DebugDirectoryEntryType.EmbeddedPortablePdb) provider = pe.ReadEmbeddedPortablePdbDebugDirectoryData(embedded);
                    else if (binary.pdbImage != null) {
                        var candidate = MetadataReaderProvider.FromPortablePdbStream(new MemoryStream(Convert.FromBase64String(binary.pdbImage)));
                        var id = new BlobContentId(candidate.GetMetadataReader().DebugMetadataHeader.Id);
                        if (debug.Any(e => e.Type == DebugDirectoryEntryType.CodeView && pe.ReadCodeViewDebugDirectoryData(e).Guid == id.Guid && e.Stamp == id.Stamp)) provider = candidate;
                        else { candidate.Dispose(); warnings.Add(new { code = "CONF_MAP_PDB_IDENTITY_MISMATCH", file = binary.file }); }
                    }
                    if (provider != null) {
                        var pdb = provider.GetMetadataReader();
                        foreach (var th in reader.TypeDefinitions) {
                            var td = reader.GetTypeDefinition(th);
                            var typeName = reader.GetString(td.Namespace) + "." + reader.GetString(td.Name);
                            var methods = td.GetMethods().Select(h => new { handle = h, method = reader.GetMethodDefinition(h) }).ToArray();
                            foreach (var m in methods) {
                                var name = reader.GetString(m.method.Name);
                                // Same-name overloads cannot be identified by name alone.
                                if (methods.Count(x => reader.GetString(x.method.Name) == name) != 1) continue;
                                var info = pdb.GetMethodDebugInformation(MetadataTokens.MethodDebugInformationHandle(MetadataTokens.GetRowNumber(m.handle)));
                                var point = info.GetSequencePoints().FirstOrDefault(p => !p.IsHidden);
                                if (point.StartLine > 0) points[typeName + "." + name] = point.StartLine;
                            }
                        }
                    }
                } catch (Exception e) when (e is BadImageFormatException || e is IOException || e is ArgumentException) {
                    warnings.Add(new { code = "CONF_MAP_PDB_UNAVAILABLE", file = binary.file });
                } finally { provider?.Dispose(); }
                var compiledViews = assembly.GetAttributes().Where(a => a.AttributeClass?.Name == "RazorCompiledItemAttribute")
                    .Select(a => a.ConstructorArguments.Length > 2 ? a.ConstructorArguments[2].Value as string : null).Where(s => s != null).ToArray();
                var razorItems = assembly.GetAttributes().Where(a => a.AttributeClass?.Name == "RazorCompiledItemAttribute" && a.ConstructorArguments.Length > 2)
                    .Select(a => new {
                        path = a.ConstructorArguments[2].Value as string,
                        type = TypeName(a.ConstructorArguments[0].Value as ITypeSymbol),
                        checksums = (a.ConstructorArguments[0].Value as ITypeSymbol)?.GetAttributes()
                            .Where(c => c.AttributeClass?.Name == "RazorSourceChecksumAttribute" && c.ConstructorArguments.Length >= 3)
                            .Select(c => new { algorithm = c.ConstructorArguments[0].Value as string, checksum = c.ConstructorArguments[1].Value as string, path = c.ConstructorArguments[2].Value as string }).ToArray()
                    }).ToArray();
                var embeddedResources = reader.ManifestResources.Select(h => reader.GetManifestResource(h)).Where(r => r.Implementation.IsNil)
                    .Select(r => reader.GetString(r.Name)).OrderBy(n => n, StringComparer.Ordinal).ToArray();
                var componentViews = Types(assembly.GlobalNamespace).Where(t => t.ContainingNamespace.ToDisplayString().StartsWith("AspNetCoreGeneratedDocument"))
                    .Select(t => new { type = TypeName(t) }).ToArray();
                assemblies.Add(new { name = assemblyName, version = assemblyVersion, file = binary.file, compiledViews, razorItems, embeddedResources, componentViews });
                foreach (var type in Types(assembly.GlobalNamespace)) {
                    if (type.Name.StartsWith("<") || type.ContainingNamespace.ToDisplayString().StartsWith("AspNetCoreGeneratedDocument")) continue;
                    var qn = type.ContainingNamespace.ToDisplayString() + "." + type.Name;
                    bool component = FrameworkMvc(type);
                    if (request.componentInspection && !component && binary.expectedName == null) continue;
                    if (binary.semanticOnly && !component) continue;
                    if ((component || binary.expectedName != null) && type.ContainingNamespace.IsGlobalNamespace) qn = type.Name;
                    var methods = type.GetMembers().OfType<IMethodSymbol>().Where(m => m.MethodKind == MethodKind.Ordinary).Select(m => new {
                        name = m.Name, signature = m.Name + "(" + string.Join(", ", m.Parameters.Select(p => TypeName(p.Type) + " " + p.Name)) + ")",
                        line = points.TryGetValue(type.ContainingNamespace + "." + type.MetadataName + "." + m.MetadataName, out var line) ? (int?)line : null,
                        attributes = Attributes(m), parameterCount = m.Parameters.Length,
                        parameterTypes = m.Parameters.Select(p => TypeName(p.Type)).ToArray(), parameterNames = m.Parameters.Select(p => p.Name).ToArray(),
                        calls = Array.Empty<object>(), accesses = Array.Empty<object>(), metadataOnly = true,
                        publicAction = m.DeclaredAccessibility == Accessibility.Public && !m.IsStatic && !m.IsGenericMethod,
                        returnType = TypeName(m.ReturnType)
                    }).ToArray();
                    types.Add(new {
                        file = binary.file, name = type.Name, qualifiedName = qn, assembly = assemblyName, metadataOnly = true, isAbstract = type.IsAbstract,
                        isViewComponent = Inherits(type, "Microsoft.AspNetCore.Mvc.ViewComponent"),
                        componentCandidate = component,
                        componentDiscoverable = component && type.DeclaredAccessibility == Accessibility.Public && type.ContainingType == null && !type.IsGenericType &&
                            type.InstanceConstructors.Any(c => c.DeclaredAccessibility == Accessibility.Public),
                        constructorDependencies = component ? type.InstanceConstructors.SelectMany(c => c.Parameters).Select(p => TypeName(p.Type)).Distinct().ToArray() : Array.Empty<string>(),
                        isTagHelper = Inherits(type, "Microsoft.AspNetCore.Razor.TagHelpers.TagHelper") || type.AllInterfaces.Any(i => TypeName(i) == "Microsoft.AspNetCore.Razor.TagHelpers.ITagHelper"),
                        typeParameters = type.TypeParameters.Select(p => p.Name).ToArray(), line = (int?)null,
                        kind = type.TypeKind == TypeKind.Interface ? "InterfaceDeclaration" : "ClassDeclaration",
                        attributes = Attributes(type, component), methods, mappings = Array.Empty<object>(), fragments = Array.Empty<object>(),
                        fields = type.GetMembers().OfType<IFieldSymbol>().ToDictionary(f => f.Name, f => TypeName(f.Type)),
                        properties = type.GetMembers().OfType<IPropertySymbol>().Select(p => new { name = p.Name, type = TypeName(p.Type), attributes = Attributes(p), line = (int?)null }).ToArray(),
                        usings = Array.Empty<string>(), syntaxErrors = 0,
                        bases = (type.BaseType == null ? Array.Empty<ITypeSymbol>() : new ITypeSymbol[] { type.BaseType }).Concat(type.Interfaces).Select(TypeName).ToArray()
                    });
                }
            } catch (Exception e) when (e is BadImageFormatException || e is IOException || e is ArgumentException) {
                warnings.Add(new { code = "CONF_MAP_METADATA_INVALID", file = binary.file });
            }
        }
        Console.Write(JsonConvert.SerializeObject(new { types, assemblies, warnings, rejectedFiles }));
    }
}
