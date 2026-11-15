using System.Diagnostics;
using System.Text;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Rendering;
using Microsoft.AspNetCore.Mvc.ViewEngines;
using Microsoft.AspNetCore.Mvc.ViewFeatures;
using Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http.Features;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal static class MvcBufferTreeTests
{
    private const string Prefix = "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n";
    private sealed class Bound : IDisposable
    {
        private readonly string path = Path.Combine(Path.GetTempPath(), "trace-g8-tree-" + Guid.NewGuid().ToString("N") + ".dll");
        internal readonly CompiledPage Page;
        internal Bound(string source, string view)
        {
            var built = FixtureCompiler.Build(Prefix + source, viewPath: view);
            File.WriteAllBytes(path, built.Image);
            var binding = built.BuildOutput!.LoadPinned(path);
            Page = built with { Assembly = binding.Assembly, Type = binding.Assembly.GetType(built.Type.FullName!)!, Binding = binding };
        }
        public void Dispose() { Page.Binding!.Dispose(); File.Delete(path); }
    }
    private sealed class Engine(IReadOnlyDictionary<string, CompiledPage> views) : ICompositeViewEngine, IRazorViewEngine
    {
        internal IServiceProvider Services = null!;
        public IReadOnlyList<IViewEngine> ViewEngines => [this];
        private ViewEngineResult Resolve(string name)
        {
            string key = name.EndsWith("Components/Lineage/Default", StringComparison.Ordinal) ? "component" : name;
            if (!views.TryGetValue(key, out var compiled)) return ViewEngineResult.NotFound(name, []);
            var page = compiled.Create(); page.Path = name;
            return ViewEngineResult.Found(name, new RazorView(this, Services.GetRequiredService<IRazorPageActivator>(), [], page,
                HtmlEncoder.Default, Services.GetRequiredService<DiagnosticListener>()));
        }
        public ViewEngineResult FindView(ActionContext context, string viewName, bool isMainPage) => Resolve(viewName);
        public ViewEngineResult GetView(string? executingFilePath, string viewPath, bool isMainPage) => Resolve(viewPath);
        public RazorPageResult FindPage(ActionContext context, string pageName) => new(pageName, []);
        public RazorPageResult GetPage(string? executingFilePath, string pagePath)
        {
            if (views.TryGetValue(pagePath, out var compiled)) { var page = compiled.Create(); page.Path = pagePath; return new(pagePath, page); }
            return new(pagePath, []);
        }
        public string GetAbsolutePath(string? executingFilePath, string? pagePath) => pagePath ?? "";
    }
    internal static async Task Run(Action<bool, string> check)
    {
        using var root = new Bound("@{ Layout = \"_TreeLayout\"; }<b>ş😀</b>" +
            "@(await Trace.RuntimeWitness.CompilerFixture.FixtureViews.Partial(ViewContext))" +
            "@(await Trace.RuntimeWitness.CompilerFixture.FixtureViews.Partial(ViewContext))" +
            "@(await Trace.RuntimeWitness.CompilerFixture.FixtureViews.Component(ViewContext))", "/Views/TreeRoot.cshtml");
        using var layout = new Bound("<main>@RenderBody()</main>", "/Views/Shared/_TreeLayout.cshtml");
        using var partial = new Bound("@addTagHelper *, Compiler\n<i>inner</i><compiler-identical></compiler-identical>" +
            "<compiler-suppress><em>discard</em></compiler-suppress>", "/Views/Shared/_LineagePartial.cshtml");
        using var component = new Bound("@addTagHelper *, Compiler\n<u>component</u><compiler-identical></compiler-identical>",
            "/Views/Shared/Components/Lineage/Default.cshtml");
        var views = new Dictionary<string, CompiledPage> {
            ["_TreeLayout"] = layout.Page, ["_LineagePartial"] = partial.Page, ["component"] = component.Page
        };
        var engine = new Engine(views);
        using var diagnostics = new DiagnosticListener("TraceG8TreeFixture");
        var collection = new ServiceCollection().AddLogging();
        collection.AddControllersWithViews().AddApplicationPart(typeof(LineageViewComponent).Assembly);
        collection.AddSingleton<DiagnosticListener>(diagnostics).AddSingleton<DiagnosticSource>(diagnostics);
        collection.AddSingleton<ICompositeViewEngine>(engine).AddSingleton<IRazorViewEngine>(engine);
        using var poolServices = collection.BuildServiceProvider();
        using var poolScope = poolServices.CreateScope();
        collection.AddSingleton<IViewBufferScope>(new OwnedMvcBufferTree.BufferScope(poolScope.ServiceProvider.GetRequiredService<IViewBufferScope>()));
        using var services = collection.BuildServiceProvider(); engine.Services = services;
        IServiceProvider renderServices = services;
        EmitterRuntime.Reset(); foreach (var bound in new[] { root, layout, partial, component }) bound.Page.Register();
        async Task<(OwnedMvcBufferTree Tree, RazorPage Page)> Render(int capacity = 8192, bool alias = false, HttpContext? actualRequest = null)
        {
            var page = root.Page.Create(); var http = actualRequest ?? page.ViewContext.HttpContext; http.RequestServices = renderServices;
            var view = new RazorView(engine, services.GetRequiredService<IRazorPageActivator>(), [], page, HtmlEncoder.Default, diagnostics);
            var tree = new OwnedMvcBufferTree(http, capacity);
            var context = new ViewContext(new ActionContext(http, new Microsoft.AspNetCore.Routing.RouteData(), new ActionDescriptor()),
                view, page.ViewContext.ViewData, new TempDataDictionary(http, new FixtureTempDataProvider()), tree.Writer, new HtmlHelperOptions());
            context.RouteData.Values["controller"] = "Tree";
            try {
                await view.RenderAsync(context);
                if (alias) tree.Writer.Write("alias");
            } finally { tree.Dispose(); }
            return (tree, page);
        }
        var first = await Render(); var snapshot = first.Tree.Read();
        var history = first.Tree.CaptureEmitterHistory();
        check(history?.Read() is { Fault: false, Closed: true }, "G8_TREE_TYPED_HISTORY_ACTUAL_LIVE_CAPTURE");
        var copied = history?.Read();
        if (copied?.Ranges.Length > 0) copied.Ranges[0] = default;
        check(history?.Read()?.Ranges.FirstOrDefault().Occurrence > 0, "G8_TREE_TYPED_HISTORY_CALLER_ARRAY_NO_AUTHORITY");
        string expected = "<main><b>ş😀</b><i>inner</i><button>same</button><i>inner</i><button>same</button><u>component</u><button>same</button></main>";
        check(Encoding.UTF8.GetString(first.Tree.CopyBytes()) == expected, "G8_TREE_ACTUAL_ROOT_LAYOUT_PARTIAL_COMPONENT_OUTPUT");
        check(snapshot.Closed && !snapshot.Fault && snapshot.SinkProfile == "OWNED_ACTUAL_MVC_BUFFER_TREE_UTF8", "G8_TREE_ACTUAL_MVC_CLOSED_PROFILE");
        check(snapshot.Ranges.Sum(r => r.Length) == expected.Length && snapshot.ByteRanges.Sum(r => r.Length) == first.Tree.CopyBytes().Length,
            "G8_TREE_EXACT_FINAL_UTF16_UTF8_COVERAGE");
        check(snapshot.Ranges.SelectMany(r => r.Regions).Select(r => r.FilePath).Distinct().Count() == 4, "G8_TREE_FOUR_EXACT_SOURCE_VIEWS");
        var inner = snapshot.Ranges.Where(r => r.Regions.Any(s => s.FilePath == "/Views/Shared/_LineagePartial.cshtml")).ToArray();
        check(inner.Select(r => r.Page).Distinct().Count() == 2 && inner.Select(r => r.Occurrence).Distinct().Count() == 4,
            "G8_TREE_IDENTICAL_PARTIAL_DISTINCT_OCCURRENCES");
        check(snapshot.Ranges.Where(r => r.Regions.Any(s => s.FilePath == "/Views/TreeRoot.cshtml")).All(r => r.Kind == SourceEmitterKind.Literal),
            "G8_TREE_INNER_CONTENT_NEVER_PARENT_EXPRESSION_ALIAS");
        check(snapshot.ByteLength > snapshot.Length, "G8_TREE_ACTUAL_UNICODE_BYTE_OFFSETS");
        var helperSets = RazorHelperLineage.Read();
        check(helperSets.Length == 5 && helperSets.All(h => !h.Fault && h.Closed && h.Executions.Length == 1 && h.Executions[0].Completed),
            "G8_TREE_PARTIAL_COMPONENT_ACTUAL_HELPER_EXECUTION_SETS");
        var helperHistory = history?.ReadHelpers();
        check(history?.ReadBuilds() is { Length: > 0 } buildRows &&
            buildRows.All(b => b is { State: "UNVERIFIED", Code: "G8_BUILD_TRANSACTION_UNAVAILABLE", Build: null }) &&
            history.Read() != null, "G8_TREE_LEGACY_BUILD_MISSING_PRESERVES_EMITTER_AND_HELPER_VALUE");
        check(helperHistory is { Length: > 0 } && helperHistory.All(h => h.State == "OBSERVED"),
            "G8_TREE_RETAINED_HELPER_SET_SAME_SOURCE_OCCURRENCES");
        check(helperHistory?.Count(h => h.Executions.Length == 1) == 5 &&
            helperHistory.Where(h => h.Executions.Length == 1).All(h => h.MutationCoverage == "IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY"),
            "G8_TREE_RETAINED_HELPERS_PARTIAL_COMPONENT_AND_SUPPRESSION");
        check(helperHistory?.Where(h => h.Executions.Length == 0).All(h => h.MutationCoverage == "NO_HELPERS") == true,
            "G8_TREE_RETAINED_LITERAL_NO_HELPER_SCOPE");
        var helperCopy = helperHistory?.FirstOrDefault(h => h.Executions.Length == 1);
        if (helperCopy != null) helperCopy.Executions[0] = default;
        check(history?.ReadHelpers()?.Where(h => h.Executions.Length == 1).All(h => h.Executions[0].Completed) == true,
            "G8_TREE_RETAINED_HELPER_ARRAY_COPY_HAS_NO_AUTHORITY");
        check(snapshot.Ranges.Where(r => r.Kind == SourceEmitterKind.TagHelper).Select(r => r.Occurrence).Distinct().Count() == 3 &&
            !Encoding.UTF8.GetString(first.Tree.CopyBytes()).Contains("discard", StringComparison.Ordinal),
            "G8_TREE_SUPPRESSED_CHILDREN_NEVER_FINAL_SOURCE_RANGES");
        var second = await Render();
        check(snapshot.RenderId > 0 && second.Tree.Read().RenderId > snapshot.RenderId, "G8_TREE_EXISTING_RENDER_ID_NAMESPACE_NO_ALIAS");
        check(!second.Tree.Read().Fault && !snapshot.Ranges.Select(r => r.Page).Intersect(second.Tree.Read().Ranges.Select(r => r.Page)).Any(),
            "G8_TREE_SAME_VIEW_TWO_REQUESTS_DISTINCT_PAGES");
        var bad = await Render(alias: true);
        check(bad.Tree.Read().Fault && bad.Tree.Read().Ranges.Length == 0 && bad.Tree.Read().ByteRanges.Length == 0, "G8_TREE_UNOWNED_ALIAS_REJECT");
        check(!first.Tree.Read().Fault && !second.Tree.Read().Fault, "G8_TREE_ALIAS_INDEPENDENT_REQUEST_PRESERVED");
        var capacity = await Render(1);
        check(capacity.Tree.Read().Fault && capacity.Tree.Read().Ranges.Length == 0 && Encoding.UTF8.GetString(capacity.Tree.CopyBytes()) == expected,
            "G8_TREE_CAPACITY_FAIL_CLOSED_OUTPUT_PRESERVED");
        // The default final text pager materializes labels; it must preserve
        // application output but cannot acquire source authority.
        engine.Services = poolScope.ServiceProvider;
        renderServices = poolScope.ServiceProvider;
        var unsupported = await Render();
        engine.Services = services;
        renderServices = services;
        check(unsupported.Tree.Read().Fault && unsupported.Tree.Read().Ranges.Length == 0 &&
            Encoding.UTF8.GetString(unsupported.Tree.CopyBytes()) == expected, "G8_TREE_DEFAULT_PAGER_UNVERIFIED_OUTPUT_PRESERVED");
        using var twice = new Bound("<main>@RenderBody()@RenderBody()</main>", "/Views/Shared/_DuplicateBody.cshtml");
        {
            twice.Page.Register(); views["_TreeLayout"] = twice.Page;
            var duplicate = await Render(); views["_TreeLayout"] = layout.Page;
            string body = expected[6..^7];
            check(Encoding.UTF8.GetString(duplicate.Tree.CopyBytes()) == "<main>" + body + body + "</main>", "G8_TREE_DUPLICATE_BODY_ACTUAL_OUTPUT_PRESERVED");
            check(duplicate.Tree.Read().Fault && duplicate.Tree.Read().Ranges.Length == 0, "G8_TREE_DUPLICATE_DRAIN_NO_SOURCE_AUTHORITY");
            check(!second.Tree.Read().Fault, "G8_TREE_DUPLICATE_BUFFER_SIBLING_PRESERVED");
        }
        using var discard = new Bound("@{ IgnoreBody(); }<main>empty</main>", "/Views/Shared/_IgnoredBody.cshtml");
        {
            discard.Page.Register(); views["_TreeLayout"] = discard.Page;
            var ignored = await Render(); views["_TreeLayout"] = layout.Page;
            check(Encoding.UTF8.GetString(ignored.Tree.CopyBytes()) == "<main>empty</main>" && !ignored.Tree.Read().Fault,
                "G8_TREE_IGNORED_BODY_OUTPUT_EXACT");
            check(ignored.Tree.Read().Ranges.All(r => r.Regions.All(s => s.FilePath == "/Views/Shared/_IgnoredBody.cshtml")) &&
                ignored.Tree.Read().Ranges.Sum(r => r.Length) == ignored.Tree.Read().Length, "G8_TREE_DISCARDED_ROOT_PARTIAL_COMPONENT_NO_FINAL_RANGES");
        }
        await HttpWrites(check, Render, expected);
        first.Page.ViewContext.HttpContext = new DefaultHttpContext();
        check(first.Tree.Read().Fault && first.Tree.Read().Ranges.Length == 0 && !second.Tree.Read().Fault, "G8_TREE_REQUEST_CONTEXT_REPLACEMENT_LOCAL_REVOKE");
        check(history?.Read() is { Fault: false }, "G8_TREE_HISTORY_RETIRED_CONTEXT_IS_NOT_SOURCE_LEASE");
        check(history?.ReadHelpers()?.All(h => h.State == "OBSERVED") == true,
            "G8_TREE_RETAINED_HELPERS_NEVER_DEREFERENCE_RETIRED_CONTEXT");
        RazorHelperLineage.Reset();
        check(history?.ReadHelpers()?.All(h => h.State == "UNVERIFIED") == true && history.Read() is { Fault: false },
            "G8_TREE_HELPER_RESET_REVOKES_ONLY_HELPER_HISTORY");
        var freshAfterReset = await Render();
        check(freshAfterReset.Tree.CaptureEmitterHistory()?.ReadHelpers()?.All(h => h.State == "OBSERVED") == true,
            "G8_TREE_HELPER_RESET_FRESH_INDEPENDENT_RENDER_PRESERVED");
        partial.Page.Binding!.Dispose();
        check(second.Tree.Read().Fault && second.Tree.Read().Ranges.Length == 0, "G8_TREE_LATE_PARTIAL_SOURCE_REVOKES_TREE");
        check(history?.Read() == null, "G8_TREE_HISTORY_LIVE_PARTIAL_SOURCE_REVOKE");
        check(history?.ReadHelpers() == null, "G8_TREE_REVOKED_SOURCE_NEVER_REGAINS_HELPER_HISTORY");
        var secondHelpers = second.Tree.CaptureEmitterHistory();
        check(secondHelpers == null, "G8_TREE_REVOKED_SHARED_PARTIAL_NO_NEW_HISTORY");
        EmitterRuntime.Reset();
        check(history?.Read() == null, "G8_TREE_HISTORY_RESET_EPOCH_CANNOT_REGAIN_IDENTITY");
    }

    private static async Task HttpWrites(Action<bool, string> check,
        Func<int, bool, HttpContext?, Task<(OwnedMvcBufferTree Tree, RazorPage Page)>> render, string expected)
    {
        var builder = WebApplication.CreateSlimBuilder(); builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(options => options.Listen(System.Net.IPAddress.Loopback, 0));
        await using var app = builder.Build();
        var observations = new System.Collections.Concurrent.ConcurrentQueue<MvcResponseWriteSnapshot>();
        app.Run(async context => {
            var rendered = await render(8192, false, context);
            var output = new OwnedMvcResponseOutput(rendered.Tree);
            string mode = context.Request.Path.Value!;
            if (mode == "/foreign") await output.WriteAsync(new DefaultHttpContext());
            else if (mode == "/cancel") { using var cancelled = new CancellationTokenSource(); cancelled.Cancel(); await output.WriteAsync(context, cancelled.Token); }
            else {
                await output.WriteAsync(context);
                if (mode == "/replay") await output.WriteAsync(context);
                if (mode == "/replace") context.Features.Set<IHttpResponseBodyFeature>(new StreamResponseBodyFeature(new MemoryStream()));
            }
            observations.Enqueue(output.Read());
        });
        await app.StartAsync();
        try {
            var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
            using var client = new HttpClient { BaseAddress = new Uri(address), Timeout = TimeSpan.FromSeconds(10) };
            foreach (string mode in new[] { "clean", "foreign", "cancel", "replay", "replace", "clean" }) {
                byte[] received = await client.GetByteArrayAsync("/" + mode);
                check(observations.TryDequeue(out var snapshot), "G8_HTTP_" + mode + "_OWNED_REQUEST_OBSERVATION");
                if (mode == "clean") {
                    check(Encoding.UTF8.GetString(received) == expected && snapshot is { State: "OBSERVED", Completed: true } &&
                        snapshot.SourceByteLength == received.LongLength, "G8_HTTP_CLEAN_ACTUAL_CLIENT_BYTES_EQUALS_SOURCE");
                    check(snapshot is { ProductCapability: "DISABLED", ParserLineage: "UNVERIFIED" }, "G8_HTTP_CLEAN_NO_PARSER_OR_PRODUCT_PROMOTION");
                } else {
                    check(snapshot is { State: "UNVERIFIED", Completed: false, SourceByteLength: 0 }, "G8_HTTP_" + mode + "_FAIL_CLOSED");
                    string code = mode switch {
                        "foreign" => "G8_RESPONSE_SOURCE_OR_REQUEST_UNVERIFIED", "cancel" => "G8_RESPONSE_WRITE_CANCELLED",
                        "replay" => "G8_RESPONSE_REPLAY", _ => "G8_RESPONSE_BINDING_CHANGED"
                    };
                    check(snapshot?.Code == code, "G8_HTTP_" + mode + "_EXACT_RET_CODE");
                    check(mode is "replay" or "replace" ? Encoding.UTF8.GetString(received) == expected : received.Length == 0,
                        "G8_HTTP_" + mode + "_NO_REISSUE_OR_FOREIGN_WRITE");
                }
                Array.Clear(received);
            }
        } finally { await app.StopAsync(); }
    }
}
