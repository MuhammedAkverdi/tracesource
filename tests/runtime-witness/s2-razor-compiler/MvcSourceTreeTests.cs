using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Razor.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Rendering;
using Microsoft.AspNetCore.Mvc.ViewEngines;
using Microsoft.AspNetCore.Mvc.ViewFeatures;
using Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers;
using Microsoft.Extensions.DependencyInjection;
using System.Diagnostics;
using System.Text.Encodings.Web;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal static class MvcSourceTreeTests
{
    internal static async Task Run(Action<bool, string> check)
    {
        string root = Path.GetFullPath("tests/bank-twin-v3/src/Bank.Web");
        string bin = Path.GetFullPath(Path.Combine(root, "bin/Release/net9.0"));
        string[] references = new[] { "Bank.Web.dll", "Bank.Core.dll", "Bank.UiKit.dll", "Refit.dll" }
            .Select(n => Path.Combine(bin, n)).ToArray();
        foreach (var reference in references) AssemblyLoadContext.Default.LoadFromAssemblyPath(reference);
        Assembly? ResolveDependency(AssemblyLoadContext context, AssemblyName requested)
        {
            var candidates = Directory.GetFiles(bin, "*.dll").Where(p => AssemblyName.GetAssemblyName(p).FullName == requested.FullName).ToArray();
            return candidates.Length == 1 ? context.LoadFromAssemblyPath(candidates[0]) : null;
        }
        AssemblyLoadContext.Default.Resolving += ResolveDependency;
        string[] views = ["/Views/Dashboard/Index.cshtml", "/Views/Shared/_Layout.cshtml",
            "/Views/Shared/_QuickActions.cshtml", "/Views/Shared/_TransactionRow.cshtml"];
        var outputs = new List<(OwnedRazorBuild Build, SourceArtifactBinding Binding, string Image)>();
        var pages = new Dictionary<string, Type>(StringComparer.Ordinal);
        try {
            string coreRoot = Path.GetFullPath("tests/bank-twin-v3/src-external/Bank.Core");
            string[] componentViews = ["/Views/Shared/Components/Menu/Default.cshtml",
                "/Views/Shared/Components/NotificationAlerts/Default.cshtml", "/Views/Shared/Components/AccountSummary/Default.cshtml"];
            foreach (var view in views.Concat(componentViews)) {
                string sourceRoot = componentViews.Contains(view) ? coreRoot : root;
                var build = OwnedRazorBuild.CompileMvcSourceTree(sourceRoot, view, ["/Views/_ViewImports.cshtml"], references);
                string image = Path.Combine(Path.GetTempPath(), "trace-g8-mvc-" + Guid.NewGuid().ToString("N") + ".dll");
                File.WriteAllBytes(image, build.Image);
                SourceArtifactBinding? binding = null;
                try {
                    binding = build.LoadPinned(image);
                    outputs.Add((build, binding, image));
                } catch { build.Dispose(); File.Delete(image); throw; }
                var item = new RazorCompiledItemLoader().LoadItems(binding.Assembly).Single();
                pages.Add(view, item.Type);
                check(binding.TryDescribe(item.Type, out var subject) && subject!.Identifier == view &&
                    subject.SourceChecksum == Convert.ToHexStringLower(SHA256.HashData(File.ReadAllBytes(sourceRoot + view))),
                    "G8_MVC_REAL_SOURCE_COMPILED_CHECKSUM");
                check(build.Read() is { Profile: "EXPLICIT_MVC_SOURCE_TREE_RAZOR", PeReplayEqual: true,
                    BankBuildCertified: false, SourceClosure: "UNVERIFIED" }, "G8_MVC_BOUNDED_COMPILER_TRANSACTION");
                check(build.Sites.All(s => !s.Spans.IsEmpty && s.Spans.All(p => p.FilePath == view)) &&
                    build.Sites.Select(s => s.Id).SequenceEqual(Enumerable.Range(1, build.Sites.Length)),
                    "G8_MVC_ACTUAL_COMPILER_SOURCE_REGIONS");
            }
            var dashboard = outputs[0].Build;
            var source = dashboard.Source;
            var target = source.IndexOf("<button type=\"button\" class=\"tab-btn active\" id=\"tab-overview\"", StringComparison.Ordinal);
            check(target >= 0 && dashboard.Sites.Count(s => s.Kind == SourceEmitterKind.Literal &&
                s.Spans.Any(p => p.AbsoluteIndex <= target && p.AbsoluteIndex + p.Length > target)) == 1,
                "G8_MVC_BT2_001_UNIQUE_LITERAL_COMPILER_SITE");
            check(dashboard.Sites.Any(s => s.Kind == SourceEmitterKind.Expression) &&
                dashboard.Sites.Any(s => s.Kind == SourceEmitterKind.TagHelper) &&
                dashboard.Sites.Any(s => s.Kind == SourceEmitterKind.Attribute), "G8_MVC_REAL_DYNAMIC_HELPER_ATTRIBUTE_OUTPUT");
            check(outputs.Select(o => o.Binding.Assembly).Distinct().Count() == views.Length + componentViews.Length,
                "G8_MVC_PAGE_MANIFESTS_HAVE_SEPARATE_ACTUAL_ASSEMBLIES");
            EmitterRuntime.Reset();
            foreach (var output in outputs) EmitterRuntime.RegisterBound(output.Binding, output.Binding.Assembly, output.Build.Source, output.Build.Sites);
            check(!EmitterRuntime.Read().Fault, "G8_MVC_REAL_VIEW_LAYOUT_PARTIAL_BOUND_MANIFESTS");
            await Render(check, pages, outputs[0].Build);
            check(!outputs[0].Binding.TryDescribe(new RazorCompiledItemLoader().LoadItems(outputs[1].Binding.Assembly).Single().Type, out _),
                "G8_MVC_FOREIGN_LAYOUT_TYPE_RET");
            NegativeCompiler(check);
            outputs[0].Build.Dispose();
            check(!outputs[0].Binding.IsLive && !outputs[0].Binding.TryDescribe(new RazorCompiledItemLoader().LoadItems(outputs[0].Binding.Assembly).Single().Type, out _),
                "G8_MVC_RETIRED_BUILD_RET");
            check(outputs[1].Binding.IsLive, "G8_MVC_INDEPENDENT_LAYOUT_BUILD_LEASE_PRESERVED");
        } finally {
            AssemblyLoadContext.Default.Resolving -= ResolveDependency;
            EmitterRuntime.Reset();
            foreach (var output in outputs) { output.Binding.Dispose(); output.Build.Dispose(); File.Delete(output.Image); }
        }
    }
    private static void NegativeCompiler(Action<bool, string> check)
    {
        string root = Path.Combine(Path.GetTempPath(), "trace-g8-mvc-negative-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        string path = Path.Combine(root, "View.cshtml");
        try {
            File.WriteAllText(path, "@{ WriteLiteral(\"unmapped\"); }<button>mapped</button>", new UTF8Encoding(false, true));
            try { using var build = OwnedRazorBuild.CompileMvcSourceTree(root, "/View.cshtml", [], []); check(false, "G8_MVC_DIRECT_UNMAPPED_WRITE_RET"); }
            catch (InvalidOperationException e) { check(e.Message == "G8_BUILD_MVC_GENERATED_CALLSITE_UNCOVERED_CALL", "G8_MVC_DIRECT_UNMAPPED_WRITE_RET"); }
            File.WriteAllText(path, "<input id=\"sample-@Model\" />", new UTF8Encoding(false, true));
            using var good = OwnedRazorBuild.CompileMvcSourceTree(root, "/View.cshtml", [], []);
            check(good.Sites.Any(s => s.Kind == SourceEmitterKind.Attribute) && good.Read()!.Profile == "EXPLICIT_MVC_SOURCE_TREE_RAZOR",
                "G8_MVC_REJECTED_TRANSACTION_RELEASES_PINS_VALID_ATTRIBUTE_NEIGHBOR");
            try { using var legacy = OwnedRazorBuild.CompileSourceTree(root, "/View.cshtml", []); check(false, "G8_MVC_LEGACY_LITERAL_PROFILE_STILL_CLOSED"); }
            catch (InvalidOperationException e) { check(e.Message.StartsWith("G8_BUILD_", StringComparison.Ordinal), "G8_MVC_LEGACY_LITERAL_PROFILE_STILL_CLOSED"); }
            try { using var duplicate = OwnedRazorBuild.CompileMvcSourceTree(root, "/View.cshtml", ["/View.cshtml"], []); check(false, "G8_MVC_DUPLICATE_SOURCE_RET"); }
            catch (InvalidOperationException e) { check(e.Message == "G8_BUILD_INPUT_SET_UNSUPPORTED", "G8_MVC_DUPLICATE_SOURCE_RET"); }
        } finally { File.Delete(path); Directory.Delete(root); }
    }
    private static async Task Render(Action<bool, string> check, IReadOnlyDictionary<string, Type> pages, OwnedRazorBuild dashboard)
    {
        var engine = new Engine(pages);
        using var diagnostics = new DiagnosticListener("TraceG8MvcFixture");
        var collection = new ServiceCollection().AddLogging();
        collection.AddControllersWithViews().AddApplicationPart(AssemblyLoadContext.Default.Assemblies.Single(a => a.GetName().Name == "Bank.Core"));
        collection.AddSingleton<DiagnosticListener>(diagnostics).AddSingleton<DiagnosticSource>(diagnostics);
        collection.AddSingleton<ICompositeViewEngine>(engine).AddSingleton<IRazorViewEngine>(engine);
        using var pool = collection.BuildServiceProvider();
        using var poolScope = pool.CreateScope();
        collection.AddSingleton<IViewBufferScope>(new OwnedMvcBufferTree.BufferScope(poolScope.ServiceProvider.GetRequiredService<IViewBufferScope>()));
        using var services = collection.BuildServiceProvider(); engine.Services = services;
        var http = new DefaultHttpContext { RequestServices = services };
        var page = engine.Page("/Views/Dashboard/Index.cshtml"); page.Layout = "/Views/Shared/_Layout.cshtml";
        var model = Activator.CreateInstance(page.GetType().BaseType!.GenericTypeArguments[0]);
        var data = new ViewDataDictionary(new EmptyModelMetadataProvider(), new ModelStateDictionary()) { Model = model };
        var view = new RazorView(engine, services.GetRequiredService<IRazorPageActivator>(), [], page, HtmlEncoder.Default, diagnostics);
        using var tree = new OwnedMvcBufferTree(http);
        var context = new ViewContext(new ActionContext(http, new Microsoft.AspNetCore.Routing.RouteData(), new ActionDescriptor()),
            view, data, new TempDataDictionary(http, new TempData()), tree.Writer, new HtmlHelperOptions());
        context.RouteData.Values["controller"] = "Dashboard";
        context.RouteData.Routers.Add(new FixtureRouter());
        await view.RenderAsync(context); tree.Dispose();
        var snapshot = tree.Read();
        check(!EmitterRuntime.Read().Fault, "G8_MVC_RENDER_ACTUAL_EMITTER_LIFETIMES");
        check(snapshot is { Closed: true, Fault: false }, "G8_MVC_RENDER_BUFFER_BYTE_LINEAGE_" + tree.DiagnosticCounts.UnsupportedWriters + "_" + tree.DiagnosticCounts.UnobservedDrains + "_" + tree.DiagnosticCounts.UnattributedWrites + "_" + tree.UnsupportedWriterProfile);
        var bytes = tree.CopyBytes();
        try {
            string html = new UTF8Encoding(false, true).GetString(bytes);
            const string opening = "<button type=\"button\" class=\"tab-btn active\" id=\"tab-overview\" data-target=\"#panel-overview\">";
            int offset = html.IndexOf(opening, StringComparison.Ordinal);
            check(offset >= 0 && html.LastIndexOf(opening, StringComparison.Ordinal) == offset &&
                html.Contains("/_content/Bank.Core/lib/jquery.min.js", StringComparison.Ordinal) &&
                html.Contains("/js/bank-app.js", StringComparison.Ordinal), "G8_MVC_RENDER_REAL_LAYOUT_BT2_001_OUTPUT");
            if (offset >= 0) {
                int start = Encoding.UTF8.GetByteCount(html.AsSpan(0, offset));
                int length = Encoding.UTF8.GetByteCount(opening);
                var ranges = snapshot.ByteRanges.Where(r => r.Start <= start && r.Start + r.Length >= start + length).ToArray();
                int sourceOffset = dashboard.Source.IndexOf(opening, StringComparison.Ordinal);
                var site = dashboard.Sites.Single(s => s.Kind == SourceEmitterKind.Literal &&
                    s.Spans.Any(p => p.AbsoluteIndex <= sourceOffset && p.AbsoluteIndex + p.Length > sourceOffset));
                int covered = sourceOffset;
                foreach (var span in site.Spans.OrderBy(s => s.AbsoluteIndex)) {
                    if (span.AbsoluteIndex <= covered && span.AbsoluteIndex + span.Length > covered) covered = span.AbsoluteIndex + span.Length;
                }
                check(sourceOffset >= 0 && covered >= sourceOffset + opening.Length, "G8_MVC_BT2_001_CONTIGUOUS_SOURCE_TOKENS_COVER_OPENING");
                check(ranges.Length == 1 && snapshot.Ranges.Count(r => r.Occurrence == ranges[0].Occurrence &&
                    r.Site == site.Id && r.Kind == SourceEmitterKind.Literal && r.Regions.SequenceEqual(site.Spans)) == 1,
                    "G8_MVC_BT2_001_UNIQUE_OUTPUT_OCCURRENCE_SOURCE");
            }
            check(tree.CaptureEmitterHistory()?.Read() is { Fault: false, Closed: true }, "G8_MVC_RETAINED_TYPED_RENDER_HISTORY");
        } finally { Array.Clear(bytes); }
    }
    private sealed class TempData : ITempDataProvider
    {
        public IDictionary<string, object> LoadTempData(HttpContext context) => new Dictionary<string, object>();
        public void SaveTempData(HttpContext context, IDictionary<string, object> values) { }
    }
    // Only a managed render fixture. Actual product route/HTTP admission is
    // separate; this placeholder must never certify a generated link target.
    private sealed class FixtureRouter : Microsoft.AspNetCore.Routing.IRouter
    {
        public Task RouteAsync(Microsoft.AspNetCore.Routing.RouteContext context) => Task.CompletedTask;
        public Microsoft.AspNetCore.Routing.VirtualPathData? GetVirtualPath(Microsoft.AspNetCore.Routing.VirtualPathContext context) => new(this, "/");
    }
    private sealed class Engine(IReadOnlyDictionary<string, Type> pages) : ICompositeViewEngine, IRazorViewEngine
    {
        internal IServiceProvider Services = null!;
        public IReadOnlyList<IViewEngine> ViewEngines => [this];
        internal RazorPage Page(string path) { var page = (RazorPage)Activator.CreateInstance(pages[path])!; page.Path = path; return page; }
        private string? Resolve(string name) => pages.ContainsKey(name) ? name :
            pages.Keys.SingleOrDefault(p => p == "/Views/Shared/" + name + ".cshtml" || p == "/Views/Shared/" + name + "/Default.cshtml");
        private ViewEngineResult View(string name)
        {
            string? path = Resolve(name);
            return path == null ? ViewEngineResult.NotFound(name, []) : ViewEngineResult.Found(path,
                new RazorView(this, Services.GetRequiredService<IRazorPageActivator>(), [], Page(path), HtmlEncoder.Default,
                    Services.GetRequiredService<DiagnosticListener>()));
        }
        public ViewEngineResult FindView(ActionContext context, string name, bool main) => View(name);
        public ViewEngineResult GetView(string? executing, string name, bool main) => View(name);
        public RazorPageResult FindPage(ActionContext context, string name) => GetPage(null, name);
        public RazorPageResult GetPage(string? executing, string name) => Resolve(name) is string path ? new(path, Page(path)) : new(name, []);
        public string GetAbsolutePath(string? executing, string? name) => name ?? "";
    }
}
