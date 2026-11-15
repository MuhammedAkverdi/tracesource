using System.Security.Cryptography;
using System.Collections.Immutable;
using System.Text;
using System.Diagnostics;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Rendering;
using Microsoft.AspNetCore.Mvc.ViewFeatures;
using Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.AspNetCore.Razor.Hosting;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal static class OwnedRazorBuildTests
{
    private static readonly UTF8Encoding utf8 = new(false, true);
    private sealed class Inputs : IDisposable
    {
        private readonly string root = Path.Combine(Path.GetTempPath(), "trace-g8-build-" + Guid.NewGuid().ToString("N"));
        internal string View => Path.Combine(root, "Owned.cshtml");
        internal string Import => Path.Combine(root, "_ViewImports.cshtml");
        internal string Image => Path.Combine(root, "Owned.dll");
        internal Inputs(string view = "<button>ş😀</button>", string import = "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@using System\n")
        {
            Directory.CreateDirectory(root);
            File.WriteAllText(View, view, utf8); File.WriteAllText(Import, import, utf8);
        }
        internal OwnedRazorBuild Compile() => OwnedRazorBuild.Compile(View, [Import]);
        public void Dispose() { foreach (var file in Directory.GetFiles(root)) File.Delete(file); Directory.Delete(root); }
    }
    private static string Hash(string path) => Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(path))).ToLowerInvariant();
    private static bool Denied(Action action)
    {
        try { action(); return false; } catch (IOException) { return true; }
    }
    private static void Reject(Action<bool, string> check, string view, string import, string name)
    {
        using var files = new Inputs(view, import);
        try { using var build = files.Compile(); check(false, name); }
        catch (InvalidOperationException e) { check(e.Message.StartsWith("G8_BUILD_", StringComparison.Ordinal), name); }
        // Failed compiler transactions must release their source/import pins.
        check(!Denied(() => File.WriteAllText(files.View, "<b>fresh</b>", utf8)) &&
            !Denied(() => File.WriteAllText(files.Import, "@using System\n", utf8)), name + "_PINS_RELEASED");
    }
    internal static async Task Run(Action<bool, string> check)
    {
        using var files = new Inputs();
        using var build = files.Compile();
        var subject = build.Read()!;
        check(subject is { TransactionState: "PROVEN", PeReplayEqual: true, BankBuildCertified: false,
            RuntimeDependencyClosureCertified: false, SourceClosure: "UNVERIFIED" } &&
            subject.Code == "G8_BUILD_OWNED_COMPILER_TRANSACTION_ONLY", "G8_BUILD_TRANSACTION_HAS_BOUNDED_AUTHORITY");
        check(subject.Sources.Length == 2 && subject.Sources[0] == new RazorBuildInput("/Views/Owned.cshtml", Hash(files.View)) &&
            subject.Sources[1] == new RazorBuildInput("/Imports/1.cshtml", Hash(files.Import)), "G8_BUILD_EXACT_VIEW_IMPORT_BYTES");
        check(subject.ReferenceCount > 0 && subject.CompilerInputCount >= 3 &&
            subject.References.Concat(subject.CompilerInputs).All(i => i.Sha256.Length == 64 && i.Identifier.StartsWith('/')),
            "G8_BUILD_COMPILER_REFERENCE_IMAGES_PINNED");
        check(Denied(() => File.WriteAllText(files.View, "<b>changed</b>", utf8)) &&
            Denied(() => File.Delete(files.View)) && Denied(() => File.WriteAllText(files.Import, "@using System.Text\n", utf8)),
            "G8_BUILD_VIEW_IMPORT_WRITE_DELETE_DENIED");
        var image = build.Image; image[0] ^= 1;
        check(build.Image[0] != image[0] && Convert.ToHexString(SHA256.HashData(build.Image)).ToLowerInvariant() == subject.ImageSha256,
            "G8_BUILD_CALLER_IMAGE_COPY_CANNOT_CHANGE_TRANSACTION");
        File.WriteAllBytes(files.Image, image);
        try { using var wrong = build.LoadPinned(files.Image); check(false, "G8_BUILD_CHANGED_IMAGE_RET"); }
        catch (InvalidOperationException e) { check(e.Message == "SOURCE_ARTIFACT_REBUILD_MISMATCH", "G8_BUILD_CHANGED_IMAGE_RET"); }
        File.WriteAllBytes(files.Image, build.Image);
        using var binding = build.LoadPinned(files.Image);
        var item = new RazorCompiledItemLoader().LoadItems(binding.Assembly).Single();
        var checksums = item.Metadata.OfType<RazorSourceChecksumAttribute>().ToArray();
        check(checksums.Length == 2 && build.MatchesChecksums(checksums), "G8_BUILD_ACTUAL_COMPILED_VIEW_AND_IMPORT_CHECKSUMS");
        check(!build.MatchesChecksums(checksums.Take(1).ToArray()) && !build.MatchesChecksums([checksums[0], checksums[0]]),
            "G8_BUILD_MISSING_DUPLICATE_IMPORT_CHECKSUM_RET");
        var wrongChecksum = checksums.Select(c => new RazorSourceChecksumAttribute(c.ChecksumAlgorithm,
            c.Identifier == "/Imports/1.cshtml" ? new string('0', 64) : c.Checksum, c.Identifier)).ToArray();
        check(!build.MatchesChecksums(wrongChecksum), "G8_BUILD_CHANGED_IMPORT_CHECKSUM_RET");
        check(binding.TryDescribe(item.Type, out var view) && view is { Identifier: "/Views/Owned.cshtml" } &&
            view.SourceChecksum == Hash(files.View) && binding.ReadBuild() == subject,
            "G8_BUILD_LOADED_TYPE_BOUND_TO_LIVE_COMPILER_TRANSACTION");
        var compiled = new CompiledPage(binding.Assembly, item.Type, build.Sites, "", build.Source, build.Image) { Binding = binding };
        EmitterRuntime.Reset(); compiled.Register();
        var page = compiled.Create(); var render = FinalOutputSubtree.Begin(page, compiled.Sites);
        await page.ExecuteAsync(); render.Dispose();
        var occurrences = EmitterRuntime.Read().Occurrences;
        var literal = occurrences.Select(o => EmitterSubtreeWitness.Read(render, o.Id).Observation).ToArray();
        check(page.Output.ToString() == "<button>ş😀</button>" && !EmitterRuntime.Read().Fault && literal.Length > 0 &&
            literal.All(o => o is { Disposition: "LITERAL", MutationCoverage: "NO_HELPERS", ProductCapability: "DISABLED" }),
            "G8_BUILD_ACTUAL_RENDER_LITERAL_ZERO_HELPERS_SUBTREE");
        check(literal.All(o => o!.View == view && o.Regions.All(r => r.FilePath == "/Views/Owned.cshtml" &&
            r.AbsoluteIndex >= 0 && r.AbsoluteIndex + r.Length <= build.Source.Length)), "G8_BUILD_RENDER_SAME_COMPILED_SOURCE_REGIONS");
        // Use the existing actual MVC tree history, rather than associating a
        // build with a response through a separate fixture binding lookup.
        var collection = new ServiceCollection().AddLogging(); collection.AddControllersWithViews();
        using var diagnostics = new DiagnosticListener("TraceG8OwnedBuild");
        collection.AddSingleton(diagnostics).AddSingleton<DiagnosticSource>(diagnostics);
        using var pool = collection.BuildServiceProvider(); using var poolScope = pool.CreateScope();
        collection.AddSingleton<IViewBufferScope>(new OwnedMvcBufferTree.BufferScope(poolScope.ServiceProvider.GetRequiredService<IViewBufferScope>()));
        using var services = collection.BuildServiceProvider();
        var mvcPage = compiled.Create(); var http = mvcPage.ViewContext.HttpContext; http.RequestServices = services;
        var mvcView = new RazorView(services.GetRequiredService<IRazorViewEngine>(), services.GetRequiredService<IRazorPageActivator>(),
            [], mvcPage, HtmlEncoder.Default, diagnostics);
        var tree = new OwnedMvcBufferTree(http);
        var context = new ViewContext(new ActionContext(http, new Microsoft.AspNetCore.Routing.RouteData(), new ActionDescriptor()),
            mvcView, mvcPage.ViewContext.ViewData, new TempDataDictionary(http, new FixtureTempDataProvider()), tree.Writer, new HtmlHelperOptions());
        await mvcView.RenderAsync(context); tree.Dispose();
        var history = tree.CaptureEmitterHistory(); var buildRows = history?.ReadBuilds();
        check(buildRows is { Length: > 0 } && buildRows.All(b => b is { State: "PROVEN", SourceClosure: "UNVERIFIED",
            Code: "G8_BUILD_SAME_COMPLETED_EMITTER_ONLY" } && b.Build == subject && b.CompiledView == view &&
            tree.Read().Ranges.Any(r => r.Occurrence == b.Occurrence && r.Page == b.Page && r.Site == b.Site)),
            "G8_BUILD_SAME_ACTUAL_MVC_COMPLETED_EMITTER_TYPED_TRANSACTION");
        if (buildRows is { Length: > 0 }) buildRows[0] = buildRows[0] with { Build = null };
        check(history?.ReadBuilds()?.All(b => b.Build == subject) == true,
            "G8_BUILD_RETAINED_ARRAY_COPY_CANNOT_CHANGE_LIVE_HISTORY");
        mvcPage.ViewContext = null!;
        check(history?.ReadBuilds()?.All(b => b.Build == subject && b.State == "PROVEN") == true,
            "G8_BUILD_COMPLETED_HISTORY_DOES_NOT_READ_RETIRED_VIEW_CONTEXT");
        check(Denied(() => File.Delete(files.Image)), "G8_BUILD_LOADED_PE_PINNED");
        using (var replay = files.Compile()) {
            check(replay.Image.AsSpan().SequenceEqual(build.Image) && replay.Read()!.Sources.SequenceEqual(subject.Sources),
                "G8_BUILD_SECOND_REAL_TRANSACTION_PE_EXACT");
        }
        var retained = subject;
        build.Dispose();
        check(history?.ReadBuilds() == null && history?.Read() == null,
            "G8_BUILD_CLOSE_REVOKES_TYPED_COMPLETED_MVC_HISTORY");
        check(!build.IsLive && build.Read() == null && !binding.IsLive && binding.ReadBuild() == null &&
            !binding.TryDescribe(item.Type, out _) && !binding.Matches(binding.Assembly, build.Source, build.Sites),
            "G8_BUILD_CLOSE_REVOKES_LOADED_TYPE_AND_SOURCE_AUTHORITY");
        check(occurrences.All(o => EmitterSubtreeWitness.Read(render, o.Id).Observation == null) && retained.SourceClosure == "UNVERIFIED",
            "G8_BUILD_CLOSE_REVOKES_COMPLETED_SUBTREE_RETAINED_RECORD_NOT_AUTHORITY");
        try { using var closed = build.LoadPinned(files.Image); check(false, "G8_BUILD_CLOSED_LOAD_RET"); }
        catch (InvalidOperationException e) { check(e.Message == "G8_BUILD_CLOSED", "G8_BUILD_CLOSED_LOAD_RET"); }
        check(!Denied(() => File.WriteAllText(files.View, "<button>fresh</button>", utf8)) &&
            !Denied(() => File.WriteAllText(files.Import, "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@using System.Text\n", utf8)),
            "G8_BUILD_CLOSE_RELEASES_VIEW_IMPORT_PINS");
        using (var fresh = files.Compile()) {
            check(fresh.Read()!.Sources.All(i => !subject.Sources.Contains(i)) && !fresh.Image.AsSpan().SequenceEqual(build.Image),
                "G8_BUILD_FRESH_CHANGED_SOURCE_IMPORT_NEW_PE");
        }
        Reject(check, "@{ var x = 1; }<b>code</b>", "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n", "G8_BUILD_CODE_PROFILE_RET");
        Reject(check, "<b>@DateTime.Now</b>", "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n", "G8_BUILD_EXPRESSION_PROFILE_RET");
        Reject(check, "<b>literal</b>", "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@addTagHelper *, Compiler\n", "G8_BUILD_HELPER_DISCOVERY_PROFILE_RET");
        Reject(check, "@functions { public void Extra() {} }<b>literal</b>", "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n", "G8_BUILD_FUNCTION_PROFILE_RET");
        Reject(check, "@section late {<b>section</b>}<b>literal</b>", "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n", "G8_BUILD_SECTION_PROFILE_RET");
        Reject(check, "<b>literal</b>", "@inherits Trace.RuntimeWitness.CompilerFixture.CustomBuildPage\n", "G8_BUILD_CUSTOM_BASE_PROFILE_RET");
        using var invalid = new Inputs();
        File.WriteAllBytes(invalid.View, [0xff]);
        try { using var rejected = invalid.Compile(); check(false, "G8_BUILD_INVALID_UTF8_RET"); }
        catch (DecoderFallbackException) { check(true, "G8_BUILD_INVALID_UTF8_RET"); }
        File.WriteAllBytes(invalid.View, [0xef, 0xbb, 0xbf, 0x61]);
        try { using var rejected = invalid.Compile(); check(false, "G8_BUILD_BOM_PROFILE_RET"); }
        catch (InvalidOperationException e) { check(e.Message == "G8_BUILD_SOURCE_ENCODING_UNSUPPORTED", "G8_BUILD_BOM_PROFILE_RET"); }
        try { using var rejected = OwnedRazorBuild.Compile(invalid.View, [invalid.Import, invalid.Import]); check(false, "G8_BUILD_DUPLICATE_INPUT_RET"); }
        catch (InvalidOperationException e) { check(e.Message == "G8_BUILD_INPUT_SET_UNSUPPORTED", "G8_BUILD_DUPLICATE_INPUT_RET"); }
        await OwnedHelpers(check);
        await SourceTree(check);
        EmitterRuntime.Reset();
    }

    private static async Task SourceTree(Action<bool, string> check)
    {
        string root = Path.Combine(Path.GetTempPath(), "trace-g8-source-tree-" + Guid.NewGuid().ToString("N"));
        string views = Path.Combine(root, "Views", "Account");
        string imports = Path.Combine(root, "Views", "_ViewImports.cshtml");
        string view = Path.Combine(views, "Detail.cshtml"), twin = Path.Combine(views, "Twin.cshtml");
        Directory.CreateDirectory(views);
        string source = "<button>ş😀</button>";
        File.WriteAllText(view, source, utf8); File.WriteAllText(twin, source, utf8);
        File.WriteAllText(imports, "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@using System\n", utf8);
        try {
            using var build = OwnedRazorBuild.CompileSourceTree(root, "/Views/Account/Detail.cshtml", ["/Views/_ViewImports.cshtml"]);
            using var other = OwnedRazorBuild.CompileSourceTree(root, "/Views/Account/Twin.cshtml", ["/Views/_ViewImports.cshtml"]);
            var subject = build.Read()!;
            check(subject.SourceIdentity == "EXPLICIT_SOURCE_TREE_IDENTIFIERS" && subject.TransactionState == "PROVEN" &&
                subject.SourceClosure == "UNVERIFIED" && !subject.BankBuildCertified && !subject.RuntimeDependencyClosureCertified,
                "G8_SOURCE_TREE_IDENTITY_IS_NOT_APPLICATION_SNAPSHOT_CERTIFICATE");
            check(subject.Sources.SequenceEqual(new[] { new RazorBuildInput("/Views/Account/Detail.cshtml", Hash(view)),
                new RazorBuildInput("/Views/_ViewImports.cshtml", Hash(imports)) }), "G8_SOURCE_TREE_EXACT_REPO_IDENTIFIERS_AND_BYTE_CHECKSUMS");
            check(subject.Sources.All(s => !s.Identifier.Contains(root, StringComparison.Ordinal)) &&
                !build.Image.AsSpan().SequenceEqual(other.Image) && build.Source == other.Source,
                "G8_SOURCE_TREE_IDENTICAL_SOURCE_DISTINCT_VIEW_PE_IDENTITY");
            string image = Path.Combine(root, "Views.dll"), otherImage = Path.Combine(root, "Twin.Views.dll");
            File.WriteAllBytes(image, build.Image); File.WriteAllBytes(otherImage, other.Image);
            using var binding = build.LoadPinned(image); using var otherBinding = other.LoadPinned(otherImage);
            var item = new RazorCompiledItemLoader().LoadItems(binding.Assembly).Single();
            var otherItem = new RazorCompiledItemLoader().LoadItems(otherBinding.Assembly).Single();
            check(binding.TryDescribe(item.Type, out var compiledView) && compiledView!.Identifier == "/Views/Account/Detail.cshtml" &&
                compiledView.SourceChecksum == Hash(view) && compiledView.Mvid == item.Type.Module.ModuleVersionId &&
                compiledView.PageTypeToken == item.Type.MetadataToken, "G8_SOURCE_TREE_ACTUAL_COMPILED_VIEW_TYPE_AND_SOURCE_IDENTITY");
            check(!binding.TryDescribe(otherItem.Type, out _) && !build.MatchesChecksums(
                otherItem.Metadata.OfType<RazorSourceChecksumAttribute>().ToArray()), "G8_SOURCE_TREE_TWIN_TYPE_CHECKSUM_SUBSTITUTION_RET");
            try { using var wrong = build.LoadPinned(otherImage); check(false, "G8_SOURCE_TREE_TWIN_VIEWS_DLL_RET"); }
            catch (InvalidOperationException e) { check(e.Message == "SOURCE_ARTIFACT_REBUILD_MISMATCH", "G8_SOURCE_TREE_TWIN_VIEWS_DLL_RET"); }
            var checksums = item.Metadata.OfType<RazorSourceChecksumAttribute>().ToArray();
            check(checksums.Length == 2 && build.MatchesChecksums(checksums), "G8_SOURCE_TREE_COMPILED_VIEW_AND_IMPORT_COMPLETE_CHECKSUM_SET");
            check(!build.MatchesChecksums(checksums.Where(c => c.Identifier != "/Views/_ViewImports.cshtml").ToArray()),
                "G8_SOURCE_TREE_MISSING_REAL_IMPORT_RET");
            check(!build.MatchesChecksums(checksums.Select(c => new RazorSourceChecksumAttribute(c.ChecksumAlgorithm,
                c.Checksum, "/Views/Foreign.cshtml")).ToArray()), "G8_SOURCE_TREE_FOREIGN_IMPORT_IDENTIFIERS_RET");
            var compiled = new CompiledPage(binding.Assembly, item.Type, build.Sites, "", build.Source, build.Image) { Binding = binding };
            EmitterRuntime.Reset(); compiled.Register(); var page = compiled.Create();
            using (var render = FinalOutputSubtree.Begin(page, compiled.Sites)) await page.ExecuteAsync();
            check(page.Output.ToString() == source && !EmitterRuntime.Read().Fault && build.Sites.All(s =>
                s.Spans.All(p => p.FilePath == "/Views/Account/Detail.cshtml")), "G8_SOURCE_TREE_REAL_RENDER_AND_EMITTER_REGIONS_PRESERVE_VIEW_IDENTIFIER");
            check(Denied(() => File.WriteAllText(view, "changed", utf8)) && Denied(() => File.Delete(imports)),
                "G8_SOURCE_TREE_READ_ONLY_SOURCE_IMPORT_PINS");
            foreach (string invalid in new[] { "/../Detail.cshtml", "Views/Account/Detail.cshtml", "//Views/Account/Detail.cshtml",
                "/Views//Account/Detail.cshtml", "/Views/Account/./Detail.cshtml", "/Views/Account/Detail.cshtml:stream.cshtml",
                "/Views/Account/Detail.cshtml ", "/Views/Account/Detail.CSHTML", "/Views\\Account/Detail.cshtml" }) {
                try { using var rejected = OwnedRazorBuild.CompileSourceTree(root, invalid, ["/Views/_ViewImports.cshtml"]);
                    check(false, "G8_SOURCE_TREE_NONCANONICAL_IDENTIFIER_RET"); }
                catch (InvalidOperationException e) { check(e.Message == "G8_BUILD_SOURCE_TREE_PATH_UNSUPPORTED", "G8_SOURCE_TREE_NONCANONICAL_IDENTIFIER_RET"); }
            }
            try { using var rejected = OwnedRazorBuild.CompileSourceTree(root, "/Views/Account/Detail.cshtml", ["/views/account/detail.cshtml"]);
                check(false, "G8_SOURCE_TREE_CASE_ALIAS_DUPLICATE_RET"); }
            catch (InvalidOperationException e) { check(e.Message == "G8_BUILD_INPUT_SET_UNSUPPORTED", "G8_SOURCE_TREE_CASE_ALIAS_DUPLICATE_RET"); }
            try { using var rejected = OwnedRazorBuild.CompileSourceTree(root, "/Views/Account/Detail.cshtml", ["/Views/Missing.cshtml"]);
                check(false, "G8_SOURCE_TREE_MISSING_IMPORT_RET"); }
            catch (IOException) { check(true, "G8_SOURCE_TREE_MISSING_IMPORT_RET"); }
            foreach (string invalidRoot in new[] { "relative-root", root + ".", root + " ", root + Path.DirectorySeparatorChar + ".." }) {
                try { using var rejected = OwnedRazorBuild.CompileSourceTree(invalidRoot, "/Views/Account/Detail.cshtml", ["/Views/_ViewImports.cshtml"]);
                    check(false, "G8_SOURCE_TREE_ROOT_ALIAS_RET"); }
                catch (InvalidOperationException e) { check(e.Message == "G8_BUILD_SOURCE_TREE_PATH_UNSUPPORTED", "G8_SOURCE_TREE_ROOT_ALIAS_RET"); }
            }
            string junction = Path.Combine(root, "Alias");
            var start = new ProcessStartInfo("cmd.exe", "/d /c mklink /J \"" + junction + "\" \"" + views + "\"") {
                CreateNoWindow = true, UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true
            };
            using (var process = Process.Start(start)!) {
                await process.StandardOutput.ReadToEndAsync(); await process.StandardError.ReadToEndAsync(); await process.WaitForExitAsync();
                check(process.ExitCode == 0 && (File.GetAttributes(junction) & FileAttributes.ReparsePoint) != 0,
                    "G8_SOURCE_TREE_ACTUAL_JUNCTION_FIXTURE_CREATED");
            }
            try {
                using var rejected = OwnedRazorBuild.CompileSourceTree(root, "/Alias/Detail.cshtml", ["/Views/_ViewImports.cshtml"]);
                check(false, "G8_SOURCE_TREE_JUNCTION_VIEW_RET");
            } catch (InvalidOperationException e) { check(e.Message == "G8_BUILD_SOURCE_TREE_PATH_UNSUPPORTED", "G8_SOURCE_TREE_JUNCTION_VIEW_RET"); }
            finally { Directory.Delete(junction); }
            check(binding.TryDescribe(item.Type, out _) && build.Read() == subject, "G8_SOURCE_TREE_NEGATIVE_SIBLING_RETAINS_LIVE_GOOD_VIEW");
            build.Dispose();
            check(binding.ReadBuild() == null && !binding.TryDescribe(item.Type, out _), "G8_SOURCE_TREE_CLOSE_REVOKES_COMPILED_VIEW_AUTHORITY");
            other.Dispose();
            File.WriteAllText(imports, "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@using System.Text\n", utf8);
            using var fresh = OwnedRazorBuild.CompileSourceTree(root, "/Views/Account/Detail.cshtml", ["/Views/_ViewImports.cshtml"]);
            check(fresh.Read()!.Sources[0] == subject.Sources[0] && fresh.Read()!.Sources[1] != subject.Sources[1] &&
                !fresh.Image.AsSpan().SequenceEqual(build.Image), "G8_SOURCE_TREE_IMPORT_CHANGE_NEW_PE_SAME_VIEW_BYTES");
            fresh.Dispose();
            File.WriteAllText(view, "<compiler-identical id=\"one\">same</compiler-identical>", utf8);
            File.WriteAllText(imports, "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@addTagHelper *, " +
                typeof(CompilerIdenticalHelper).Assembly.GetName().Name + "\n", utf8);
            using var helperBuild = OwnedRazorBuild.CompileSourceTreeWithOwnedHelpers(root, "/Views/Account/Detail.cshtml", ["/Views/_ViewImports.cshtml"]);
            string helperImage = Path.Combine(root, "Helper.Views.dll");
            File.WriteAllBytes(helperImage, helperBuild.Image);
            using var helperBinding = helperBuild.LoadPinned(helperImage);
            var helperItem = new RazorCompiledItemLoader().LoadItems(helperBinding.Assembly).Single();
            check(helperBinding.TryDescribe(helperItem.Type, out var helperView) && helperView!.Identifier == "/Views/Account/Detail.cshtml" &&
                helperView.SourceChecksum == Hash(view) && helperBuild.Read()!.SourceTree &&
                helperBuild.Read()!.Profile == "EXPLICIT_IMPORTS_OWNED_TAG_HELPERS_RAZOR",
                "G8_SOURCE_TREE_HELPER_SAME_COMPILED_VIEW_IMPORT_IDENTITY");
            var helperPage = new CompiledPage(helperBinding.Assembly, helperItem.Type, helperBuild.Sites, "", helperBuild.Source,
                helperBuild.Image) { Binding = helperBinding };
            EmitterRuntime.Reset(); helperPage.Register(); var actualPage = helperPage.Create();
            using (var render = FinalOutputSubtree.Begin(actualPage, helperPage.Sites)) await actualPage.ExecuteAsync();
            check(actualPage.Output.ToString() == "<button id=\"one\">same</button>" && RazorHelperLineage.Read().Length == 1 && RazorHelperLineage.Read().All(s =>
                s.CompiledView == helperView && s.TypeBinding == "COMPILER_METADATA_AND_RUNTIME_TYPE_IDENTITY_ONLY" && !s.Fault),
                "G8_SOURCE_TREE_ACTUAL_HELPER_RENDER_RETAINS_TYPE_AND_VIEW_BINDING");
        } finally {
            // This exact, generated fixture root owns all descendants.
            Directory.Delete(root, recursive: true);
        }
    }

    private static async Task OwnedHelpers(Action<bool, string> check)
    {
        string imports = "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@addTagHelper *, " +
            typeof(CompilerIdenticalHelper).Assembly.GetName().Name + "\n";
        using var files = new Inputs("<compiler-identical id=\"one\">same</compiler-identical>" +
            "<compiler-suppress>child</compiler-suppress><section>literal</section>", imports);
        using var build = OwnedRazorBuild.CompileWithOwnedHelpers(files.View, [files.Import]);
        var subject = build.Read()!;
        check(subject.Profile == "EXPLICIT_IMPORTS_OWNED_TAG_HELPERS_RAZOR" && subject.TransactionState == "PROVEN" &&
            subject.SourceClosure == "UNVERIFIED" && !subject.BankBuildCertified && !subject.RuntimeDependencyClosureCertified,
            "G8_BUILD_OWNED_HELPER_BOUNDED_TRANSACTION");
        check(subject.Sources[0].Sha256 == Hash(files.View) && subject.Sources[1].Sha256 == Hash(files.Import) &&
            subject.References.Any(r => r.Identifier == "/References/" + Path.GetFileName(typeof(CompilerIdenticalHelper).Assembly.Location)),
            "G8_BUILD_OWNED_HELPER_SOURCE_IMPORT_METADATA_IMAGE_INPUTS");
        check(build.Sites.Any(s => s.Kind == SourceEmitterKind.TagHelper) && build.Sites.SelectMany(s => s.Helpers)
            .All(h => h.AssemblyName == typeof(CompilerIdenticalHelper).Assembly.GetName().Name),
            "G8_BUILD_OWNED_HELPER_DESCRIPTORS_ONLY_PINNED_ASSEMBLY");
        File.WriteAllBytes(files.Image, build.Image);
        using var binding = build.LoadPinned(files.Image);
        var item = new RazorCompiledItemLoader().LoadItems(binding.Assembly).Single();
        check(binding.TryDescribe(item.Type, out var view) && binding.ReadBuild() == subject &&
            build.MatchesChecksums(item.Metadata.OfType<RazorSourceChecksumAttribute>().ToArray()),
            "G8_BUILD_OWNED_HELPER_LOADED_VIEW_SAME_IMPORT_CHECKSUMS");
        var identity = new HelperTypeIdentity(typeof(CompilerIdenticalHelper).FullName!, typeof(CompilerIdenticalHelper).Assembly.GetName().Name!);
        check(binding.TryResolveOwnedHelper(identity, out var actualType, out bool applies) && applies &&
            ReferenceEquals(actualType, typeof(CompilerIdenticalHelper)), "G8_BUILD_OWNED_HELPER_EXACT_RUNTIME_TYPE_OBJECT");
        check(subject.OwnedHelperTypes.Length == 2 && subject.OwnedHelperTypes.All(h =>
            h.Mvid == typeof(CompilerIdenticalHelper).Module.ModuleVersionId && h.TypeToken > 0 &&
            h.ReferenceSha256 == Hash(typeof(CompilerIdenticalHelper).Assembly.Location)),
            "G8_BUILD_OWNED_HELPER_TYPES_SAME_PINNED_METADATA_IMAGE");
        check(subject.OwnedHelperTypes.All(h => h.ManagedBinding is { State: "PROVEN",
            Code: "G8_HELPER_CLR_METADATA_AND_DECLARED_IL_EQUAL", Coverage: "DECLARED_METHODS_AND_NESTED_TYPES_ONLY",
            NativeExecutionCertified: false, DependencyClosureCertified: false } &&
            h.ManagedBinding.MetadataSha256.Length == 64 && h.ManagedBinding.Methods.Length > 0 &&
            h.ManagedBinding.Methods.All(m => m.Mvid == h.Mvid && m.MethodToken > 0 && m.IlSha256.Length == 64)),
            "G8_BUILD_HELPER_MANAGED_BINDING_PROVEN_BOUNDED");
        ManagedHelperImage(check);
        await DispatchHelperImage(check);
        foreach (var wrong in new[] { identity with { AssemblyName = "ForeignAssembly" },
            identity with { TypeName = typeof(CompilerForwardHelper).FullName! }, identity with { TypeName = "MissingHelper" } })
            check(!binding.TryResolveOwnedHelper(wrong, out var wrongType, out bool wrongApplies) && wrongApplies && wrongType == null,
                "G8_BUILD_OWNED_HELPER_FOREIGN_UNUSED_MISSING_TYPE_NO_FALLBACK");
        var compiled = new CompiledPage(binding.Assembly, item.Type, build.Sites, "", build.Source, build.Image) { Binding = binding };
        EmitterRuntime.Reset(); compiled.Register();
        for (int i = 0; i < 2; i++) {
            var page = compiled.Create();
            using (var render = FinalOutputSubtree.Begin(page, compiled.Sites)) await page.ExecuteAsync();
            check(page.Output.ToString() == "<button id=\"one\">same</button><section>literal</section>",
                "G8_BUILD_OWNED_HELPER_ACTUAL_SYNC_ASYNC_SUPPRESSION_RENDER_" + i);
        }
        var scopes = RazorHelperLineage.Read();
        check(scopes.All(s => s.TypeBinding == "COMPILER_METADATA_AND_RUNTIME_TYPE_IDENTITY_ONLY"),
            "G8_BUILD_OWNED_HELPER_ACTUAL_RENDER_USES_TRANSACTION_TYPE_SET");
        check(scopes.All(s => s.Executions.All(e => {
            var helper = subject.OwnedHelperTypes.Single(h => h.Mvid == e.Type.Mvid && h.TypeToken == e.Type.Token);
            var methods = helper.DispatchBinding!.Methods;
            bool Same(string role, HelperMethodSubject method) => methods.Any(m => m.Role == role &&
                m.Method.Mvid == method.Mvid && m.Method.MethodToken == method.Token);
            return Same("INIT", e.Init) && Same("PROCESS_ASYNC", e.ProcessAsync) &&
                (e.Process is HelperMethodSubject process ? Same("PROCESS", process) : methods.All(m => m.Role != "PROCESS"));
        })), "G8_HELPER_DISPATCH_SAME_BUILD_ACTUAL_SYNC_ASYNC_EXECUTION_IDENTITIES");
        check(scopes.Length == 4 && scopes.All(s => s.Closed && !s.Fault && s.CompiledView == view &&
            s.Executions.Length == 1 && s.Executions.All(e => e.InitCompleted && e.Completed)),
            "G8_BUILD_OWNED_HELPER_ACTUAL_COMPLETED_SET_AND_LOADED_VIEW");
        check(scopes.Select(s => s.Page).Distinct().Count() == 2 && scopes.Select(s => s.Occurrence).Distinct().Count() == 4 &&
            scopes.SelectMany(s => s.Executions).Select(e => e.Instance).Distinct().Count() == 4,
            "G8_BUILD_OWNED_HELPER_TWO_RENDER_INSTANCES_NOT_COLLAPSED");
        check(scopes.Any(s => s.Executions[0].Process != null) && scopes.Any(s => s.Executions[0].Process == null &&
            s.Executions[0].TagNameIsNull), "G8_BUILD_OWNED_HELPER_SYNC_AND_ASYNC_DISPATCH_DISTINCT");
        using (var replay = OwnedRazorBuild.CompileWithOwnedHelpers(files.View, [files.Import]))
            check(replay.Image.AsSpan().SequenceEqual(build.Image), "G8_BUILD_OWNED_HELPER_REAL_REPLAY_PE_EQUAL");
        build.Dispose();
        check(!binding.TryResolveOwnedHelper(identity, out var closedType, out bool closedApplies) && closedApplies && closedType == null,
            "G8_BUILD_OWNED_HELPER_CLOSED_TRANSACTION_NO_NAME_FALLBACK");
        check(binding.ReadBuild() == null && !binding.IsLive && RazorHelperLineage.Read().All(s => s.Fault),
            "G8_BUILD_OWNED_HELPER_CLOSE_REVOKES_SOURCE_AND_HELPER_SCOPE");
        foreach (var (source, import, name) in new[] {
            ("<compiler-identical>@DateTime.Now</compiler-identical>", imports, "EXPRESSION"),
            ("<compiler-identical value=\"@DateTime.Now\">same</compiler-identical>", imports, "ATTRIBUTE_EXPRESSION"),
            ("@section later { <b>late</b> }<compiler-identical>same</compiler-identical>", imports, "SECTION"),
            ("<compiler-identical>same</compiler-identical>", "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@addTagHelper *, ForeignAssembly\n", "FOREIGN_DESCRIPTOR"),
            ("<section>literal</section>", imports, "MISSING_HELPER") }) {
            using var invalid = new Inputs(source, import);
            try { using var rejected = OwnedRazorBuild.CompileWithOwnedHelpers(invalid.View, [invalid.Import]);
                check(false, "G8_BUILD_OWNED_HELPER_" + name + "_RET"); }
            catch (InvalidOperationException e) { check(e.Message.StartsWith("G8_BUILD_", StringComparison.Ordinal),
                "G8_BUILD_OWNED_HELPER_" + name + "_RET"); }
            check(!Denied(() => File.WriteAllText(invalid.View, "<b>fresh</b>", utf8)),
                "G8_BUILD_OWNED_HELPER_" + name + "_PINS_RELEASED");
        }
    }

    private static async Task DispatchHelperImage(Action<bool, string> check)
    {
        var syncType = typeof(CompilerIdenticalHelper);
        var asyncType = typeof(CompilerSuppressHelper);
        var images = OwnedHelperDispatchBinding.Targets(syncType).Concat(OwnedHelperDispatchBinding.Targets(asyncType))
            .Select(t => t.Method.Module).Distinct().ToImmutableDictionary(m => m, m => File.ReadAllBytes(m.Assembly.Location));
        var sync = OwnedHelperDispatchBinding.Read(syncType, images)!;
        var async = OwnedHelperDispatchBinding.Read(asyncType, images)!;
        check(sync is { State: "PROVEN", Code: "G8_HELPER_INTERFACE_DISPATCH_MANAGED_IL_EQUAL",
            Coverage: "INTERFACE_TARGETS_AND_EXACT_FRAMEWORK_SYNC_DISPATCH_ONLY",
            NativeExecutionCertified: false, DependencyClosureCertified: false } &&
            sync.Methods.Select(m => m.Role).SequenceEqual(new[] { "ORDER", "INIT", "PROCESS_ASYNC", "PROCESS" }),
            "G8_HELPER_DISPATCH_SYNC_BOUNDED_PROVEN");
        check(sync.Methods.All(m => m.ReferenceSha256.Length == 64 && m.MetadataSha256.Length == 64 && m.Method.IlSha256.Length == 64) &&
            sync.Methods.Single(m => m.Role == "PROCESS").Method.Mvid == syncType.Module.ModuleVersionId &&
            sync.Methods.Where(m => m.Role != "PROCESS").All(m => m.Method.Mvid == typeof(Microsoft.AspNetCore.Razor.TagHelpers.TagHelper).Module.ModuleVersionId),
            "G8_HELPER_DISPATCH_INHERITED_FRAMEWORK_AND_OWNED_MODULES");
        check(async.Methods.Select(m => m.Role).SequenceEqual(new[] { "ORDER", "INIT", "PROCESS_ASYNC" }) &&
            async.Methods.Single(m => m.Role == "PROCESS_ASYNC").Method.MethodToken == asyncType.GetMethod("ProcessAsync")!.MetadataToken,
            "G8_HELPER_DISPATCH_ASYNC_OVERRIDE_NO_INFERRED_SYNC_PROCESS");
        var framework = typeof(Microsoft.AspNetCore.Razor.TagHelpers.TagHelper).Module;
        check(OwnedHelperDispatchBinding.Read(syncType, images.Remove(framework)) == null,
            "G8_HELPER_DISPATCH_MISSING_FRAMEWORK_REFERENCE_RET");
        check(OwnedHelperDispatchBinding.Read(syncType, images.SetItem(framework, images[syncType.Module])) == null,
            "G8_HELPER_DISPATCH_FOREIGN_FRAMEWORK_REFERENCE_RET");
        var method = OwnedHelperDispatchBinding.Targets(syncType).Single(t => t.Role == "PROCESS_ASYNC").Method;
        byte[] original = images[framework];
        using var pe = new System.Reflection.PortableExecutable.PEReader(new MemoryStream(original, false));
        var metadata = System.Reflection.Metadata.PEReaderExtensions.GetMetadataReader(pe);
        var definition = metadata.GetMethodDefinition((System.Reflection.Metadata.MethodDefinitionHandle)
            System.Reflection.Metadata.Ecma335.MetadataTokens.Handle(method.MetadataToken));
        var section = pe.PEHeaders.SectionHeaders.Single(s => definition.RelativeVirtualAddress >= s.VirtualAddress &&
            definition.RelativeVirtualAddress < s.VirtualAddress + s.VirtualSize);
        int offset = section.PointerToRawData + definition.RelativeVirtualAddress - section.VirtualAddress;
        int header = (original[offset] & 3) == 2 ? 1 : (original[offset + 1] >> 4) * 4;
        byte[] changed = (byte[])original.Clone(); changed[offset + header] ^= 1;
        check(OwnedHelperDispatchBinding.Read(syncType, images.SetItem(framework, changed)) == null,
            "G8_HELPER_DISPATCH_SAME_METADATA_CHANGED_FRAMEWORK_IL_RET");
        byte[] changedMetadata = (byte[])original.Clone(); changedMetadata[pe.PEHeaders.MetadataStartOffset + pe.PEHeaders.MetadataSize - 1] ^= 1;
        check(OwnedHelperDispatchBinding.Read(syncType, images.SetItem(framework, changedMetadata)) == null,
            "G8_HELPER_DISPATCH_SAME_MVID_CHANGED_FRAMEWORK_METADATA_RET");
        check(OwnedHelperDispatchBinding.Read(typeof(string), images) == null,
            "G8_HELPER_DISPATCH_NON_HELPER_RET");
        check(OwnedHelperDispatchBinding.Read(syncType, images) != null && OwnedHelperDispatchBinding.Read(asyncType, images) != null,
            "G8_HELPER_DISPATCH_INVALID_SIBLING_PRESERVES_SYNC_ASYNC");
        using var files = new Inputs("<compiler-hidden-process>child</compiler-hidden-process>",
            "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@addTagHelper *, " + syncType.Assembly.GetName().Name + "\n");
        using var build = OwnedRazorBuild.CompileWithOwnedHelpers(files.View, [files.Import]);
        var subject = build.Read()!;
        var dispatch = subject.OwnedHelperTypes.Single().DispatchBinding!;
        check(dispatch.Methods.Single(m => m.Role == "PROCESS").Method.MethodToken ==
            typeof(Microsoft.AspNetCore.Razor.TagHelpers.TagHelper).GetMethod("Process")!.MetadataToken &&
            dispatch.Methods.All(m => subject.References.Any(r => r.Sha256 == m.ReferenceSha256)),
            "G8_HELPER_DISPATCH_HIDDEN_PROCESS_IGNORED_SAME_BUILD_REFERENCES");
        File.WriteAllBytes(files.Image, build.Image);
        using var binding = build.LoadPinned(files.Image);
        var item = new RazorCompiledItemLoader().LoadItems(binding.Assembly).Single();
        var compiled = new CompiledPage(binding.Assembly, item.Type, build.Sites, "", build.Source, build.Image) { Binding = binding };
        EmitterRuntime.Reset(); compiled.Register(); CompilerHiddenProcessHelper.HiddenCalls = 0;
        var page = compiled.Create(); await page.ExecuteAsync();
        var scopes = RazorHelperLineage.Read();
        check(page.Output.ToString() == "<compiler-hidden-process>child</compiler-hidden-process>" &&
            CompilerHiddenProcessHelper.HiddenCalls == 0 && scopes.Length == 1 && !scopes[0].Fault &&
            scopes[0].Executions.Single().Process == new HelperMethodSubject(framework.ModuleVersionId,
                typeof(Microsoft.AspNetCore.Razor.TagHelpers.TagHelper).GetMethod("Process")!.MetadataToken),
            "G8_HELPER_DISPATCH_ACTUAL_RENDER_HIDDEN_METHOD_NEVER_CALLED");
        // Corrupt only this build's private retained framework image after capture.
        // No caller certificate is accepted; every live boundary must revoke it.
        var field = typeof(OwnedRazorBuild).GetField("dispatchReferenceImages", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!;
        var retained = (System.Collections.Immutable.ImmutableDictionary<System.Reflection.Module, byte[]>)field.GetValue(build)!;
        retained[framework][offset + header] ^= 1;
        check(!build.IsLive && build.Read() == null && binding.ReadBuild() == null &&
            build.ResolveOwnedHelper(subject.OwnedHelperTypes[0].Identity) == null,
            "G8_HELPER_DISPATCH_CHANGED_PRIVATE_IMAGE_REVOKES_SAME_BUILD");
        check(RazorHelperLineage.Read().All(s => s.Fault), "G8_HELPER_DISPATCH_CHANGED_IMAGE_REVOKES_HELPER_LINEAGE");
        using var fresh = OwnedRazorBuild.CompileWithOwnedHelpers(files.View, [files.Import]);
        check(fresh.IsLive && fresh.Read()!.OwnedHelperTypes.All(h => h.DispatchBinding?.State == "PROVEN"),
            "G8_HELPER_DISPATCH_FAULTED_BUILD_PRESERVES_FRESH_BUILD");
    }

    private static void ManagedHelperImage(Action<bool, string> check)
    {
        var type = typeof(CompilerIdenticalHelper);
        byte[] image = File.ReadAllBytes(type.Assembly.Location);
        var binding = OwnedHelperManagedBinding.Read(type, image)!;
        check(binding != null && binding.Methods.Any(m => m.MethodToken == type.GetMethod("Process")!.MetadataToken),
            "G8_HELPER_ACTUAL_SYNC_DECLARED_IL_EQUAL");
        var asyncType = typeof(CompilerSuppressHelper);
        var asyncBinding = OwnedHelperManagedBinding.Read(asyncType, image)!;
        var nestedMethods = asyncType.GetNestedTypes(System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public)
            .SelectMany(t => t.GetMethods(System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic |
                System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.DeclaredOnly));
        check(asyncBinding != null && nestedMethods.Any(m => m.Name == "MoveNext" &&
            asyncBinding.Methods.Any(s => s.MethodToken == m.MetadataToken)), "G8_HELPER_ASYNC_STATE_MACHINE_IL_INCLUDED");
        check(OwnedHelperManagedBinding.Read(typeof(string), image) == null,
            "G8_HELPER_FOREIGN_LOADED_MODULE_RET");
        check(OwnedHelperManagedBinding.Read(type, [0, 1, 2]) == null,
            "G8_HELPER_TRUNCATED_REFERENCE_IMAGE_RET");
        using var pe = new System.Reflection.PortableExecutable.PEReader(new MemoryStream(image, false));
        byte[] changedMetadata = (byte[])image.Clone();
        changedMetadata[pe.PEHeaders.MetadataStartOffset + pe.PEHeaders.MetadataSize - 1] ^= 1;
        check(OwnedHelperManagedBinding.Read(type, changedMetadata) == null,
            "G8_HELPER_SAME_MVID_CHANGED_RAW_METADATA_RET");
        var metadata = System.Reflection.Metadata.PEReaderExtensions.GetMetadataReader(pe);
        var method = type.GetMethod("Process")!;
        var definition = metadata.GetMethodDefinition((System.Reflection.Metadata.MethodDefinitionHandle)
            System.Reflection.Metadata.Ecma335.MetadataTokens.Handle(method.MetadataToken));
        var section = pe.PEHeaders.SectionHeaders.Single(s => definition.RelativeVirtualAddress >= s.VirtualAddress &&
            definition.RelativeVirtualAddress < s.VirtualAddress + s.VirtualSize);
        int offset = section.PointerToRawData + definition.RelativeVirtualAddress - section.VirtualAddress;
        int header = (image[offset] & 3) == 2 ? 1 : ((image[offset] | image[offset + 1] << 8) >> 12) * 4;
        byte[] changedIl = (byte[])image.Clone(); changedIl[offset + header] ^= 1;
        check(OwnedHelperManagedBinding.Read(type, changedIl) == null,
            "G8_HELPER_SAME_METADATA_CHANGED_DECLARED_IL_RET");
        var moveNext = nestedMethods.Single(m => m.Name == "MoveNext");
        var asyncDefinition = metadata.GetMethodDefinition((System.Reflection.Metadata.MethodDefinitionHandle)
            System.Reflection.Metadata.Ecma335.MetadataTokens.Handle(moveNext.MetadataToken));
        var asyncSection = pe.PEHeaders.SectionHeaders.Single(s => asyncDefinition.RelativeVirtualAddress >= s.VirtualAddress &&
            asyncDefinition.RelativeVirtualAddress < s.VirtualAddress + s.VirtualSize);
        int asyncOffset = asyncSection.PointerToRawData + asyncDefinition.RelativeVirtualAddress - asyncSection.VirtualAddress;
        int asyncHeader = ((image[asyncOffset] | image[asyncOffset + 1] << 8) >> 12) * 4;
        byte[] changedAsync = (byte[])image.Clone(); changedAsync[asyncOffset + asyncHeader] ^= 1;
        check((image[asyncOffset] & 3) == 3 && OwnedHelperManagedBinding.Read(asyncType, changedAsync) == null,
            "G8_HELPER_SAME_METADATA_CHANGED_ASYNC_MOVENEXT_IL_RET");
        byte[] changedStack = (byte[])image.Clone(); changedStack[asyncOffset + 2] ^= 1;
        check(OwnedHelperManagedBinding.Read(asyncType, changedStack) == null,
            "G8_HELPER_SAME_IL_CHANGED_METHOD_HEADER_RET");
        check(OwnedHelperManagedBinding.Read(type, image) is { State: "PROVEN" } &&
            OwnedHelperManagedBinding.Read(asyncType, image) is { State: "PROVEN" },
            "G8_HELPER_CHANGED_IMAGE_RET_PRESERVES_ACTUAL_SYNC_ASYNC_NEIGHBORS");
    }
}

public abstract class CustomBuildPage : Microsoft.AspNetCore.Mvc.Razor.RazorPage<object> { }
