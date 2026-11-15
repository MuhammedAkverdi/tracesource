using System.Collections.Immutable;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Razor.Hosting;
using Microsoft.AspNetCore.Razor.Language;
using Microsoft.AspNetCore.Razor.Language.Intermediate;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace Trace.RuntimeWitness.CompilerSpike;

internal sealed record RazorBuildInput(string Identifier, string Sha256);
internal sealed record OwnedHelperTypeSubject(HelperTypeIdentity Identity, Guid Mvid, int TypeToken, string ReferenceSha256)
{
    internal OwnedHelperManagedSubject? ManagedBinding { get; init; }
    internal OwnedHelperDispatchSubject? DispatchBinding { get; init; }
}
internal sealed record RazorBuildSubject(string Profile, string ImageSha256,
    ImmutableArray<RazorBuildInput> Sources, ImmutableArray<RazorBuildInput> References,
    ImmutableArray<RazorBuildInput> CompilerInputs)
{
    internal ImmutableArray<OwnedHelperTypeSubject> OwnedHelperTypes { get; init; } = [];
    internal string SourceIdentity => SourceTree ? "EXPLICIT_SOURCE_TREE_IDENTIFIERS" : "TRACE_OWNED_SYNTHETIC_IDENTIFIERS";
    internal bool SourceTree { get; init; }
    internal string Code => "G8_BUILD_OWNED_COMPILER_TRANSACTION_ONLY";
    internal string TransactionState => "PROVEN";
    internal string SourceClosure => "UNVERIFIED";
    internal int ReferenceCount => References.Length;
    internal int CompilerInputCount => CompilerInputs.Length;
    internal bool PeReplayEqual => true;
    internal bool BankBuildCertified => false;
    internal bool RuntimeDependencyClosureCertified => false;
}

// A host-local compiler transaction for explicit, TRACE-owned literal views.
// This is NOT application recipe/request admission. No proposed PE/checksum or
// serialized certificate is accepted. Imports are explicit; filesystem import
// discovery, SDK generators, external TagHelper/RCL discovery and bank builds are outside
// this profile. Loaded compiler/runtime authentication remains the host's job.
internal sealed class OwnedRazorBuild : IDisposable
{
    private static readonly UTF8Encoding utf8 = new(false, true);
    private readonly object sync = new();
    private readonly List<FileStream> pins = [];
    private readonly ImmutableArray<RazorBuildInput> sources;
    private readonly ImmutableArray<RazorBuildInput> references, compilerInputs;
    private readonly GeneratedBuildOutput output;
    private readonly byte[] image;
    private readonly bool ownedHelpers;
    private readonly ImmutableDictionary<HelperTypeIdentity, Type> helperTypes;
    private readonly ImmutableArray<OwnedHelperTypeSubject> helperSubjects;
    private readonly byte[]? helperReferenceImage;
    private readonly ImmutableDictionary<Module, byte[]> dispatchReferenceImages;
    private readonly bool sourceTree;
    private readonly bool mvcProfile;
    private bool closed;
    internal string Source { get; }
    internal ImmutableArray<EmitterSite> Sites { get; }
    internal byte[] Image => (byte[])image.Clone();
    internal bool IsLive { get { lock (sync) return ManagedBindingLive(); } }
    internal bool IsNoOutputViewStart => mvcProfile && sourceTree && Sites.IsEmpty && sources[0].Identifier.EndsWith("/_ViewStart.cshtml", StringComparison.Ordinal);
    internal bool IsNoOutputViewStartFor(string identifier) => IsNoOutputViewStart && sources[0].Identifier == identifier;

    private sealed record Input(string Identifier, string Source, string Sha256);
    private sealed class Item(Input input) : RazorProjectItem
    {
        public override string BasePath => "/";
        public override string FilePath => input.Identifier;
        public override string PhysicalPath => input.Identifier;
        public override string RelativePhysicalPath => input.Identifier.TrimStart('/');
        public override bool Exists => true;
        public override Stream Read() => new MemoryStream(utf8.GetBytes(input.Source), false);
    }
    private OwnedRazorBuild(string source, ImmutableArray<RazorBuildInput> sources,
        ImmutableArray<RazorBuildInput> references, ImmutableArray<RazorBuildInput> compilers,
        byte[] image, ImmutableArray<EmitterSite> sites, List<FileStream> pins, bool ownedHelpers,
        ImmutableDictionary<HelperTypeIdentity, Type> helperTypes, ImmutableArray<OwnedHelperTypeSubject> helperSubjects, bool sourceTree,
        byte[]? helperReferenceImage, ImmutableDictionary<Module, byte[]> dispatchReferenceImages, bool mvcProfile = false)
    {
        Source = source; this.sources = sources; this.references = references;
        compilerInputs = compilers; this.image = image; Sites = sites;
        this.ownedHelpers = ownedHelpers;
        this.helperTypes = helperTypes; this.helperSubjects = helperSubjects;
        this.helperReferenceImage = helperReferenceImage;
        this.dispatchReferenceImages = dispatchReferenceImages;
        this.sourceTree = sourceTree;
        this.mvcProfile = mvcProfile;
        this.pins.AddRange(pins);
        output = GeneratedBuildOutput.Capture(image, sites, source, this);
    }
    internal static OwnedRazorBuild Compile(string viewPath, IReadOnlyList<string> importPaths)
        => CompileCore(viewPath, importPaths, false);
    // The descriptor provider sees only the pinned instrumenter assembly. No
    // caller descriptor, assembly name, callback or serialized certificate is
    // accepted. This does not authenticate the actual loaded helper/runtime.
    internal static OwnedRazorBuild CompileWithOwnedHelpers(string viewPath, IReadOnlyList<string> importPaths)
        => CompileCore(viewPath, importPaths, true);
    // Explicit local build INPUT, not the application's source snapshot authority.
    // Preserve real relative identifiers without invoking customer MSBuild,
    // discovery, restore, generators, or accepting a proposed checksum/image.
    internal static OwnedRazorBuild CompileSourceTree(string root, string viewIdentifier,
        IReadOnlyList<string> importIdentifiers)
        => CompileSourceTreeCore(root, viewIdentifier, importIdentifiers, false);
    internal static OwnedRazorBuild CompileSourceTreeWithOwnedHelpers(string root, string viewIdentifier,
        IReadOnlyList<string> importIdentifiers)
        => CompileSourceTreeCore(root, viewIdentifier, importIdentifiers, true);
    // Explicit local compiler transaction for MVC expressions/layout/partials.
    // References are actual pinned compiler inputs, never proposed descriptors
    // or a claimed Views DLL. This does not certify request/native execution.
    internal static OwnedRazorBuild CompileMvcSourceTree(string root, string viewIdentifier,
        IReadOnlyList<string> importIdentifiers, IReadOnlyList<string> referencePaths)
        => CompileSourceTreeCore(root, viewIdentifier, importIdentifiers, false, referencePaths.ToArray());
    private static OwnedRazorBuild CompileSourceTreeCore(string root, string viewIdentifier,
        IReadOnlyList<string> importIdentifiers, bool ownedHelpers, string[]? mvcReferences = null)
    {
        if (!Path.IsPathFullyQualified(root) || root.StartsWith("\\\\", StringComparison.Ordinal) || importIdentifiers.Count > 32)
            throw new InvalidOperationException("G8_BUILD_SOURCE_TREE_PATH_UNSUPPORTED");
        if (root[Path.GetPathRoot(root)!.Length..].Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            .Any(p => p is "." or ".." || p.EndsWith('.') || p.EndsWith(' ')))
            throw new InvalidOperationException("G8_BUILD_SOURCE_TREE_PATH_UNSUPPORTED");
        root = Path.GetFullPath(root);
        CheckLocalPath(root);
        string[] identifiers = new[] { viewIdentifier }.Concat(importIdentifiers.ToArray()).ToArray();
        string Resolve(string identifier) {
            if (string.IsNullOrEmpty(identifier) || !identifier.StartsWith('/') || identifier.StartsWith("//", StringComparison.Ordinal) ||
                identifier.Contains('\\') || identifier.Contains(':') || !identifier.EndsWith(".cshtml", StringComparison.Ordinal) ||
                identifier[1..].Split('/').Any(p => p.Length == 0 || p is "." or ".." || p.EndsWith('.') || p.EndsWith(' ') ||
                    p.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0))
                throw new InvalidOperationException("G8_BUILD_SOURCE_TREE_PATH_UNSUPPORTED");
            string path = Path.GetFullPath(Path.Combine(root, identifier[1..].Replace('/', Path.DirectorySeparatorChar)));
            string relative = Path.GetRelativePath(root, path).Replace(Path.DirectorySeparatorChar, '/');
            if ("/" + relative != identifier) throw new InvalidOperationException("G8_BUILD_SOURCE_TREE_PATH_UNSUPPORTED");
            CheckLocalPath(path);
            return path;
        }
        var paths = identifiers.Select(Resolve).ToArray();
        return CompileCore(paths[0], paths.Skip(1).ToArray(), ownedHelpers, identifiers, mvcReferences);
    }
    private static void CheckLocalPath(string path)
    {
        // No UNC, ADS, Windows path aliases, symlink/junction or missing input.
        if (path.StartsWith("\\\\", StringComparison.Ordinal) || path[Path.GetPathRoot(path)!.Length..].Contains(':'))
            throw new InvalidOperationException("G8_BUILD_SOURCE_TREE_PATH_UNSUPPORTED");
        for (string? part = path; part != null; part = Path.GetDirectoryName(part)) {
            if ((File.GetAttributes(part) & FileAttributes.ReparsePoint) != 0 ||
                Path.GetFileName(part).EndsWith('.') || Path.GetFileName(part).EndsWith(' '))
                throw new InvalidOperationException("G8_BUILD_SOURCE_TREE_PATH_UNSUPPORTED");
        }
    }
    private static OwnedRazorBuild CompileCore(string viewPath, IReadOnlyList<string> importPaths, bool ownedHelpers,
        string[]? sourceIdentifiers = null, string[]? mvcReferences = null)
    {
        var pins = new List<FileStream>();
        try {
            // Snapshot caller collections before use. Hold all source/import and
            // reference files against write/delete until this transaction closes.
            if (importPaths.Count > 32) throw new InvalidOperationException("G8_BUILD_INPUT_SET_UNSUPPORTED");
            var imports = importPaths.ToArray();
            var paths = new[] { viewPath }.Concat(imports).Select(Path.GetFullPath).ToArray();
            if (paths.Length > 33 || paths.Distinct(StringComparer.OrdinalIgnoreCase).Count() != paths.Length)
                throw new InvalidOperationException("G8_BUILD_INPUT_SET_UNSUPPORTED");
            byte[] Pin(string path) {
                var pin = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
                pins.Add(pin);
                if (pin.Length > 128 * 1024 * 1024) throw new InvalidOperationException("G8_BUILD_INPUT_CAPACITY");
                using var memory = new MemoryStream(); pin.CopyTo(memory); return memory.ToArray();
            }
            var inputs = paths.Select((path, i) => {
                if (sourceIdentifiers != null) CheckLocalPath(path);
                var bytes = Pin(path);
                if (sourceIdentifiers != null) CheckLocalPath(path);
                if (bytes.Length > 1024 * 1024 || bytes.AsSpan().StartsWith(new byte[] { 0xef, 0xbb, 0xbf }))
                    throw new InvalidOperationException("G8_BUILD_SOURCE_ENCODING_UNSUPPORTED");
                var text = utf8.GetString(bytes);
                return new Input(sourceIdentifiers?[i] ?? (i == 0 ? "/Views/Owned.cshtml" : $"/Imports/{i}.cshtml"), text,
                    Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant());
            }).ToArray();
            if (mvcReferences != null) {
                // MVC SDK's default imports are compiler recipe input, not a
                // customer file. Record their exact private bytes/checksum too.
                const string defaults = "@using System\n@using System.Collections.Generic\n@using System.Linq\n@using System.Threading.Tasks\n" +
                    "@using Microsoft.AspNetCore.Mvc\n@using Microsoft.AspNetCore.Mvc.Rendering\n@using Microsoft.AspNetCore.Mvc.ViewFeatures\n" +
                    "@inject Microsoft.AspNetCore.Mvc.Rendering.IHtmlHelper<TModel> Html\n" +
                    "@inject Microsoft.AspNetCore.Mvc.IViewComponentHelper Component\n@inject Microsoft.AspNetCore.Mvc.IUrlHelper Url\n" +
                    "@inject Microsoft.AspNetCore.Mvc.ViewFeatures.IModelExpressionProvider ModelExpressionProvider\n";
                inputs = [inputs[0], new Input("/__TRACE/MvcDefaultImports.cshtml", defaults,
                    Convert.ToHexStringLower(SHA256.HashData(utf8.GetBytes(defaults)))), .. inputs.Skip(1)];
            }
            var compilerPaths = new[] { typeof(RazorProjectEngine).Assembly.Location,
                typeof(CSharpCompilation).Assembly.Location, typeof(Compilation).Assembly.Location,
                typeof(SourceEmitterPass).Assembly.Location }.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            // Pin compiler/instrumenter files as inputs, without claiming that a
            // file digest proves the CLR's loaded compiler image authentication.
            static RazorBuildInput Describe(string category, string path, byte[] bytes) =>
                new("/" + category + "/" + Path.GetFileName(path), Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant());
            var compilerInputs = compilerPaths.Select(path => Describe("Compiler", path, Pin(path))).ToImmutableArray();
            if (mvcReferences != null) {
                if (mvcReferences.Length > 64 || mvcReferences.Distinct(StringComparer.OrdinalIgnoreCase).Count() != mvcReferences.Length)
                    throw new InvalidOperationException("G8_BUILD_MVC_REFERENCE_SET_UNSUPPORTED");
                foreach (var path in mvcReferences) {
                    if (!Path.IsPathFullyQualified(path) || Path.GetFullPath(path) != path || !path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("G8_BUILD_MVC_REFERENCE_PATH_UNSUPPORTED");
                    CheckLocalPath(path);
                }
            }
            var referencePaths = ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!)
                .Split(Path.PathSeparator).Append(typeof(SourceEmitterPass).Assembly.Location).Concat(mvcReferences ?? [])
                .Distinct(StringComparer.OrdinalIgnoreCase).Order(StringComparer.Ordinal).ToArray();
            var referenceImages = referencePaths.Select(path => (Path: path, Bytes: Pin(path))).ToArray();
            var referenceInputs = referenceImages.Select(r => Describe("References", r.Path, r.Bytes)).ToImmutableArray();
            if (referenceInputs.Select(r => r.Identifier).Distinct(StringComparer.OrdinalIgnoreCase).Count() != referenceInputs.Length)
                throw new InvalidOperationException("G8_BUILD_REFERENCE_SET_UNSUPPORTED");
            var references = referenceImages.Select(r => MetadataReference.CreateFromImage(r.Bytes)).ToArray();
            int ownedIndex = Array.FindIndex(referenceImages,
                r => r.Path.Equals(typeof(SourceEmitterPass).Assembly.Location, StringComparison.OrdinalIgnoreCase));
            var ownedReference = references[ownedIndex];
            var first = CompileOnce(inputs, references, ownedHelpers ? ownedReference : null, mvcReferences != null);
            var second = CompileOnce(inputs, references, ownedHelpers ? ownedReference : null, mvcReferences != null);
            if (first.Generated != second.Generated || !first.Image.AsSpan().SequenceEqual(second.Image) ||
                !SameSites(first.Sites, second.Sites)) throw new InvalidOperationException("G8_BUILD_REPLAY_MISMATCH");
            var helperTypes = ImmutableDictionary.CreateBuilder<HelperTypeIdentity, Type>();
            var helperSubjects = ImmutableArray.CreateBuilder<OwnedHelperTypeSubject>();
            var dispatchImages = ImmutableDictionary.CreateBuilder<Module, byte[]>();
            if (ownedHelpers) {
                // Keep the actual Type object selected by this compiler transaction.
                // Compare actual raw CLR metadata and declared managed bodies with
                // the same pinned compiler reference. Native execution and arbitrary
                // helper dependencies/operations remain outside this certificate.
                using var metadataImage = new PEReader(new MemoryStream(referenceImages[ownedIndex].Bytes, false));
                var metadata = metadataImage.GetMetadataReader();
                var assembly = typeof(SourceEmitterPass).Assembly;
                var mvid = metadata.GetGuid(metadata.GetModuleDefinition().Mvid);
                var assemblyName = metadata.GetString(metadata.GetAssemblyDefinition().Name);
                string MetadataTypeName(TypeDefinitionHandle handle) {
                    var definition = metadata.GetTypeDefinition(handle);
                    string name = metadata.GetString(definition.Name);
                    var parent = definition.GetDeclaringType();
                    if (!parent.IsNil) return MetadataTypeName(parent) + "+" + name;
                    string ns = metadata.GetString(definition.Namespace);
                    return ns.Length == 0 ? name : ns + "." + name;
                }
                foreach (var identity in first.Sites.SelectMany(s => s.Helpers).Distinct()) {
                    var type = assembly.GetType(identity.TypeName, false, false);
                    if (type == null || identity.AssemblyName != assemblyName ||
                        !ReferenceEquals(type.Module, assembly.ManifestModule) || type.Module.ModuleVersionId != mvid ||
                        !typeof(Microsoft.AspNetCore.Razor.TagHelpers.ITagHelper).IsAssignableFrom(type))
                        throw new InvalidOperationException("G8_BUILD_HELPER_TYPE_BINDING_UNAVAILABLE");
                    if (MetadataTypeName((TypeDefinitionHandle)MetadataTokens.Handle(type.MetadataToken)) != identity.TypeName)
                        throw new InvalidOperationException("G8_BUILD_HELPER_TYPE_BINDING_UNAVAILABLE");
                    helperTypes.Add(identity, type);
                    var managed = OwnedHelperManagedBinding.Read(type, referenceImages[ownedIndex].Bytes)
                        ?? throw new InvalidOperationException("G8_BUILD_HELPER_MANAGED_IMAGE_MISMATCH");
                    foreach (var module in OwnedHelperDispatchBinding.Targets(type).Select(t => t.Method.Module).Distinct()) {
                        if (dispatchImages.ContainsKey(module)) continue;
                        var matches = referenceImages.Where(r => r.Path.Equals(module.Assembly.Location, StringComparison.OrdinalIgnoreCase)).ToArray();
                        if (matches.Length != 1) throw new InvalidOperationException("G8_BUILD_HELPER_DISPATCH_UNAVAILABLE");
                        dispatchImages.Add(module, matches[0].Bytes);
                    }
                    var dispatch = OwnedHelperDispatchBinding.Read(type, dispatchImages.ToImmutable())
                        ?? throw new InvalidOperationException("G8_BUILD_HELPER_DISPATCH_IMAGE_MISMATCH");
                    helperSubjects.Add(new(identity, mvid, type.MetadataToken, referenceInputs[ownedIndex].Sha256)
                        { ManagedBinding = managed, DispatchBinding = dispatch });
                }
            }
            var result = new OwnedRazorBuild(inputs[0].Source,
                inputs.Select(i => new RazorBuildInput(i.Identifier, i.Sha256)).ToImmutableArray(),
                referenceInputs, compilerInputs, first.Image, first.Sites, pins, ownedHelpers,
                helperTypes.ToImmutable(), helperSubjects.ToImmutable(), sourceIdentifiers != null,
                ownedHelpers ? referenceImages[ownedIndex].Bytes : null, dispatchImages.ToImmutable(), mvcReferences != null);
            pins.Clear(); return result;
        } catch { foreach (var pin in pins) pin.Dispose(); throw; }
    }
    private sealed record Emission(byte[] Image, string Generated, ImmutableArray<EmitterSite> Sites);
    private sealed class LiteralProfilePass(bool ownedHelpers) : IntermediateNodePassBase, IRazorDirectiveClassifierPass
    {
        internal bool Invalid { get; private set; }
        public override int Order => int.MinValue;
        protected override void ExecuteCore(RazorCodeDocument document, DocumentIntermediateNode node) => Invalid = Unsupported(node);
        private bool Unsupported(IntermediateNode node) =>
            node is CSharpCodeIntermediateNode or CSharpExpressionIntermediateNode ||
            node is TagHelperIntermediateNode && !ownedHelpers ||
            node is DirectiveIntermediateNode directive && directive.Directive.Directive is not ("inherits" or "using" or "namespace") &&
                !(ownedHelpers && directive.Directive.Directive == "addTagHelper") ||
            node.Children.Any(Unsupported);
    }
    private static Emission CompileOnce(Input[] inputs, MetadataReference[] references, MetadataReference? ownedReference, bool mvcProfile = false)
    {
        var pass = new SourceEmitterPass(mvcProfile);
        var profile = new LiteralProfilePass(ownedReference != null);
        // Process explicit source documents only. No project filesystem read,
        // implicit imports, supplied descriptors, generators or application callbacks.
        var engine = RazorProjectEngine.Create(RazorConfiguration.Default, RazorProjectFileSystem.Create("."), builder => {
            Microsoft.AspNetCore.Mvc.Razor.Extensions.RazorExtensions.Register(builder);
            if (mvcProfile) {
                var targets = builder.Features.OfType<IRazorTargetExtensionFeature>().Single().TargetExtensions;
                var original = targets.OfType<Microsoft.AspNetCore.Razor.Language.Extensions.IDefaultTagHelperTargetExtension>().Single();
                targets.Remove(original); targets.Add(new PropertyEmitterTarget(original, pass));
            }
            // Inspect imports/directives before MVC lowering removes them. An
            // unused helper directive or deferred section is still outside this
            // closed build profile even if its emitted writes look literal.
            if (!mvcProfile) builder.Features.Add(profile);
            builder.Features.Add(pass);
        });
        var descriptors = Array.Empty<TagHelperDescriptor>();
        string? helperAssemblyName = null;
        if (mvcProfile) {
            var metadata = CSharpCompilation.Create("TraceMvcHelperDescriptors", references: references,
                options: new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
            var context = new TagHelperDescriptorProviderContext(metadata);
            new Microsoft.CodeAnalysis.Razor.DefaultTagHelperDescriptorProvider().Execute(context);
            descriptors = context.Results.ToArray();
        } else if (ownedReference != null) {
            var metadata = CSharpCompilation.Create("TraceOwnedHelperDescriptors", references: references,
                options: new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
            var assembly = metadata.GetAssemblyOrModuleSymbol(ownedReference) as IAssemblySymbol
                ?? throw new InvalidOperationException("G8_BUILD_HELPER_METADATA_UNAVAILABLE");
            helperAssemblyName = assembly.Name;
            var context = new TagHelperDescriptorProviderContext(metadata, assembly);
            new Microsoft.CodeAnalysis.Razor.DefaultTagHelperDescriptorProvider().Execute(context);
            descriptors = context.Results.ToArray();
            if (descriptors.Length == 0 || descriptors.Any(d => d.AssemblyName != assembly.Name))
                throw new InvalidOperationException("G8_BUILD_HELPER_METADATA_UNAVAILABLE");
        }
        var document = engine.Process(RazorSourceDocument.ReadFrom(new Item(inputs[0])), "mvc",
            inputs.Skip(1).Select(i => RazorSourceDocument.ReadFrom(new Item(i))).ToImmutableArray(), descriptors);
        var generated = document.GetCSharpDocument();
        if (generated.Diagnostics.Any(d => d.Severity == RazorDiagnosticSeverity.Error) ||
            (!mvcProfile && profile.Invalid) || pass.Invalid || pass.Sites.Count == 0 &&
                (!mvcProfile || !inputs[0].Identifier.EndsWith("/_ViewStart.cshtml", StringComparison.Ordinal)) || !mvcProfile && (pass.Sites.Any(s =>
                s.Kind != SourceEmitterKind.Literal && (ownedReference == null || s.Kind != SourceEmitterKind.TagHelper)) ||
            pass.Sites.SelectMany(s => s.Helpers).Any(h => h.AssemblyName != helperAssemblyName) ||
            ownedReference != null && !pass.Sites.Any(s => s.Kind == SourceEmitterKind.TagHelper)))
            throw new InvalidOperationException("G8_BUILD_LITERAL_PROFILE_UNSUPPORTED");
        var tree = CSharpSyntaxTree.ParseText(generated.Text);
        var compilation = CSharpCompilation.Create(mvcProfile ? "TraceMvcRazor_" + Convert.ToHexString(SHA256.HashData(utf8.GetBytes(inputs[0].Identifier + "\n" + generated.Text))) : "TraceOwnedRazorView", [tree], references,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, optimizationLevel: OptimizationLevel.Release, deterministic: true));
        var page = tree.GetRoot().DescendantNodes().OfType<Microsoft.CodeAnalysis.CSharp.Syntax.ClassDeclarationSyntax>().SingleOrDefault();
        var pageSymbol = page == null ? null : compilation.GetSemanticModel(tree).GetDeclaredSymbol(page);
        bool noOutputViewStart = mvcProfile && pass.Sites.Count == 0 && inputs[0].Identifier.EndsWith("/_ViewStart.cshtml", StringComparison.Ordinal) &&
            GeneratedCallsiteVerifier.VerifyNoOutputViewStart(compilation.GetSemanticModel(tree));
        if (mvcProfile) {
            var errors = compilation.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).Select(d => d.Id).Distinct().Order().ToArray();
            if (errors.Length != 0) throw new InvalidOperationException("G8_BUILD_MVC_CSHARP_" + string.Join('_', errors));
            if (pageSymbol?.BaseType?.OriginalDefinition.ToDisplayString() != "Microsoft.AspNetCore.Mvc.Razor.RazorPage<TModel>")
                throw new InvalidOperationException("G8_BUILD_MVC_PAGE_BASE_UNSUPPORTED");
            string detail = "UNVERIFIED";
            if (!noOutputViewStart && !GeneratedCallsiteVerifier.Verify(compilation.GetSemanticModel(tree), pass.Sites, code => detail = code, mvcProfile: true))
                throw new InvalidOperationException("G8_BUILD_MVC_GENERATED_CALLSITE_" + detail);
        }
        if (pageSymbol?.BaseType?.OriginalDefinition.ToDisplayString() != "Microsoft.AspNetCore.Mvc.Razor.RazorPage<TModel>" ||
            compilation.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error) ||
            !noOutputViewStart && !GeneratedCallsiteVerifier.Verify(compilation.GetSemanticModel(tree), pass.Sites, mvcProfile: mvcProfile))
            throw new InvalidOperationException("G8_BUILD_COMPILER_DIAGNOSTICS");
        using var image = new MemoryStream();
        if (!compilation.Emit(image).Success) throw new InvalidOperationException("G8_BUILD_EMIT_FAILED");
        return new(image.ToArray(), generated.Text.ToString(), pass.Sites.ToImmutableArray());
    }
    private static bool SameSites(ImmutableArray<EmitterSite> first, ImmutableArray<EmitterSite> second) =>
        first.Length == second.Length && first.Where((s, i) => s.Id != second[i].Id || s.Kind != second[i].Kind ||
            !s.Spans.SequenceEqual(second[i].Spans) || !s.Helpers.SequenceEqual(second[i].Helpers)).Any() == false;
    internal bool MatchesChecksums(IReadOnlyList<RazorSourceChecksumAttribute> checksums)
    {
        lock (sync) return ManagedBindingLive() && checksums.Count == sources.Length &&
            checksums.Select(c => c.Identifier).Distinct(StringComparer.Ordinal).Count() == sources.Length &&
            sources.All(s => checksums.Count(c => c.Identifier == s.Identifier &&
                c.ChecksumAlgorithm.Equals("SHA256", StringComparison.OrdinalIgnoreCase) &&
                c.Checksum.Equals(s.Sha256, StringComparison.OrdinalIgnoreCase)) == 1);
    }
    internal SourceArtifactBinding LoadPinned(string path)
    {
        lock (sync) {
            if (!ManagedBindingLive()) throw new InvalidOperationException("G8_BUILD_CLOSED");
            return output.LoadPinned(path);
        }
    }
    internal RazorBuildSubject? Read()
    {
        lock (sync) return !ManagedBindingLive() ? null : new(mvcProfile ? "EXPLICIT_MVC_SOURCE_TREE_RAZOR" : ownedHelpers ? "EXPLICIT_IMPORTS_OWNED_TAG_HELPERS_RAZOR" : "EXPLICIT_IMPORTS_LITERAL_RAZOR", Convert.ToHexString(SHA256.HashData(image)).ToLowerInvariant(),
            sources, references, compilerInputs) { OwnedHelperTypes = helperSubjects, SourceTree = sourceTree };
    }
    internal bool HasOwnedHelperProfile => ownedHelpers;
    internal Type? ResolveOwnedHelper(HelperTypeIdentity identity)
    { lock (sync) return ManagedBindingLive() && ownedHelpers && helperTypes.TryGetValue(identity, out var type) ? type : null; }
    // Re-read actual CLR observations at every lease boundary; a retained record
    // never authenticates a later runtime image. Failure retires this build only.
    private bool ManagedBindingLive()
    {
        if (closed) return false;
        if (!ownedHelpers) return true;
        if (helperReferenceImage == null || helperSubjects.Any(subject =>
            !helperTypes.TryGetValue(subject.Identity, out var type) ||
            OwnedHelperManagedBinding.Read(type, helperReferenceImage) is not OwnedHelperManagedSubject live ||
            subject.ManagedBinding is not OwnedHelperManagedSubject expected ||
            live.MetadataSha256 != expected.MetadataSha256 || !live.Methods.SequenceEqual(expected.Methods) ||
            OwnedHelperDispatchBinding.Read(type, dispatchReferenceImages) is not OwnedHelperDispatchSubject dispatch ||
            subject.DispatchBinding is not OwnedHelperDispatchSubject expectedDispatch ||
            !dispatch.Methods.SequenceEqual(expectedDispatch.Methods))) {
            Dispose(); return false;
        }
        return true;
    }
    public void Dispose()
    {
        lock (sync) { if (closed) return; closed = true; foreach (var pin in pins) pin.Dispose(); }
    }
}
