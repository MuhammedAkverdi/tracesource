using System.Diagnostics;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Html;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Rendering;
using Microsoft.AspNetCore.Mvc.ViewEngines;
using Microsoft.AspNetCore.Mvc.ViewFeatures;
using Microsoft.AspNetCore.Razor.TagHelpers;
using Microsoft.Extensions.DependencyInjection;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal static class CompilerViewTests
{
    private const string Prefix = "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n";
    private static string Helpers(string markup) => Prefix + "@addTagHelper *, " + typeof(CompilerViewTests).Assembly.GetName().Name + "\n" + markup;
    private static async Task<(string Output, OutputSubtreeSnapshot Snapshot, HelperSubtreeSnapshot[] Helpers)> Render(bool instrument)
    {
        var parent = FixtureCompiler.Build(Prefix + "<button>literal</button>@(await Trace.RuntimeWitness.CompilerFixture.FixtureViews.Partial(ViewContext))" +
            "@(await Trace.RuntimeWitness.CompilerFixture.FixtureViews.Partial(ViewContext))" +
            "@(await Trace.RuntimeWitness.CompilerFixture.FixtureViews.Component(ViewContext))", instrument, viewPath: "/Views/Parent.cshtml");
        var partial = FixtureCompiler.Build(Helpers("<compiler-identical></compiler-identical>"), instrument, viewPath: "/Views/Shared/_LineagePartial.cshtml");
        var component = FixtureCompiler.Build(Helpers("<compiler-identical></compiler-identical>"), instrument, viewPath: "/Views/Shared/Components/Lineage/Default.cshtml");
        var engine = new FixtureViewEngine(partial, component);
        using var diagnostics = new DiagnosticListener("TraceG8Fixture");
        var collection = new ServiceCollection().AddLogging();
        collection.AddControllersWithViews().AddApplicationPart(typeof(LineageViewComponent).Assembly);
        collection.AddSingleton<DiagnosticListener>(diagnostics).AddSingleton<DiagnosticSource>(diagnostics);
        collection.AddSingleton<ICompositeViewEngine>(engine).AddSingleton<IRazorViewEngine>(engine);
        using var services = collection.BuildServiceProvider();
        engine.Services = services;
        EmitterRuntime.Reset();
        if (instrument) { parent.Register(); partial.Register(); component.Register(); }
        var page = parent.Create();
        var http = page.ViewContext.HttpContext; http.RequestServices = services;
        var rootView = new RazorView(engine, services.GetRequiredService<IRazorPageActivator>(), Array.Empty<IRazorPage>(), page,
            HtmlEncoder.Default, diagnostics);
        page.ViewContext = new ViewContext(new ActionContext(http, new Microsoft.AspNetCore.Routing.RouteData(),
            new Microsoft.AspNetCore.Mvc.Abstractions.ActionDescriptor()), rootView, page.ViewContext.ViewData,
            new TempDataDictionary(http, new FixtureTempDataProvider()), page.Output, new HtmlHelperOptions());
        page.ViewContext.RouteData.Values["controller"] = "Parent";
        var sink = page.Output;
        var render = instrument ? FinalOutputSubtree.Begin(page, parent.Sites) : null;
        await page.ExecuteAsync(); render?.Dispose();
        return (sink.ToString()!, render?.Read() ?? default!, RazorHelperLineage.Read());
    }
    internal static async Task Run(Action<bool, string> check)
    {
        var baseline = await Render(false); var observed = await Render(true);
        check(observed.Output == baseline.Output && observed.Output == "<button>literal</button><button>same</button><button>same</button><button>same</button>",
            "MVC_ACTUAL_PARTIAL_COMPONENT_BASELINE_OUTPUT");
        check(observed.Helpers.Length == 3 && observed.Helpers.All(r => !r.Fault && r.Closed && r.Executions.Length == 1 && r.Executions.All(e => e.Completed)),
            "MVC_INNER_PARTIAL_COMPONENT_HELPER_SETS_OBSERVED");
        check(observed.Helpers.SelectMany(r => r.Regions).Select(r => r.FilePath).Distinct().Order().SequenceEqual(new[] {
            "/Views/Shared/Components/Lineage/Default.cshtml", "/Views/Shared/_LineagePartial.cshtml" }.Order()), "MVC_INNER_SOURCE_PATHS_NEVER_PARENT_ALIAS");
        check(observed.Helpers.Select(r => r.Page).Distinct().Count() == 3 && observed.Helpers.Select(r => r.Occurrence).Distinct().Count() == 3,
            "MVC_IDENTICAL_INNER_OUTPUT_DISTINCT_PAGE_OCCURRENCES");
        check(!observed.Snapshot.Fault && observed.Snapshot.Closed && observed.Snapshot.Ranges.Sum(r => r.Length) == observed.Output.Length,
            "MVC_PARENT_FINAL_WRITER_COVERAGE");
        check(observed.Snapshot.Ranges.Where(r => r.Kind == SourceEmitterKind.Expression).All(r => r.Regions.All(s => s.FilePath == "/Views/Parent.cshtml")) &&
            observed.Snapshot.Ranges.Any(r => r.Kind == SourceEmitterKind.Expression), "MVC_BUFFERED_INNER_OUTPUT_CONSERVATIVE_PARENT_EXPRESSION");
        await FlushTests(check);
    }
    private static async Task FlushTests(Action<bool, string> check)
    {
        var compiled = FixtureCompiler.Build(Prefix + "<b>ş😀</b>@{ await Output.FlushAsync(); }<i>last</i>");
        foreach (bool reverse in new[] { false, true }) {
            var baseline = FixtureCompiler.Build(compiled.Source, false).Create(); var plainSink = new ChunkWriter(reverse);
            baseline.ViewContext.Writer = plainSink; await baseline.ExecuteAsync(); await plainSink.FlushAsync();
            EmitterRuntime.Reset(); compiled.Register(); var page = compiled.Create(); var sink = new ChunkWriter(reverse);
            page.ViewContext.Writer = sink; var render = FinalOutputSubtree.Begin(page, compiled.Sites);
            await page.ExecuteAsync(); await page.Output.FlushAsync(); render.Dispose();
            var snapshot = render.Read();
            check(sink.Bytes().SequenceEqual(plainSink.Bytes()) && sink.Flushes == 2, "BUFFER_FLUSH_" + reverse + "_ACTUAL_BASELINE_PRESERVED");
            check(snapshot.Fault && snapshot.Closed && snapshot.Ranges.Length == 0 && snapshot.Length == "<b>ş😀</b><i>last</i>".Length && snapshot.Length != sink.Bytes().Length,
                "BUFFER_FLUSH_" + reverse + "_UNSUPPORTED_WRITER_NO_BYTE_CERTIFICATE");
            if (reverse) check(System.Text.Encoding.UTF8.GetString(sink.Bytes()) == "<i>last</i><b>ş😀</b>" &&
                snapshot.Ranges.Length == 0,
                "BUFFER_REORDERED_FLUSH_NO_SOURCE_RANGES");
        }
    }
    private sealed class ChunkWriter(bool reverse) : TextWriter
    {
        private readonly System.Text.StringBuilder pending = new();
        private readonly List<byte[]> chunks = new();
        internal int Flushes;
        public override System.Text.Encoding Encoding => System.Text.Encoding.UTF8;
        public override void Write(string? value) => pending.Append(value);
        public override void Write(char value) => pending.Append(value);
        public override void Write(char[] buffer, int index, int count) => pending.Append(buffer, index, count);
        public override void Flush() { chunks.Add(Encoding.GetBytes(pending.ToString())); pending.Clear(); Flushes++; }
        public override Task FlushAsync() { Flush(); return Task.CompletedTask; }
        internal byte[] Bytes() => (reverse ? chunks.AsEnumerable().Reverse() : chunks).SelectMany(c => c).ToArray();
    }
}

internal sealed class FixtureTempDataProvider : ITempDataProvider
{
    public IDictionary<string, object> LoadTempData(Microsoft.AspNetCore.Http.HttpContext context) => new Dictionary<string, object>();
    public void SaveTempData(Microsoft.AspNetCore.Http.HttpContext context, IDictionary<string, object> values) { }
}

public static class FixtureViews
{
    public static Task<IHtmlContent> Partial(ViewContext context)
    {
        var helper = context.HttpContext.RequestServices.GetRequiredService<IHtmlHelper>();
        ((IViewContextAware)helper).Contextualize(context);
        return helper.PartialAsync("_LineagePartial");
    }
    public static Task<IHtmlContent> Component(ViewContext context)
    {
        var helper = context.HttpContext.RequestServices.GetRequiredService<IViewComponentHelper>();
        ((IViewContextAware)helper).Contextualize(context);
        return helper.InvokeAsync("Lineage");
    }
}

public sealed class LineageViewComponent : ViewComponent
{
    public IViewComponentResult Invoke() => View("Default");
}

// Only name resolution is a fixture seam. HtmlHelper.PartialAsync, the MVC
// component invoker and RazorView.RenderAsync execute the actual framework.
internal sealed class FixtureViewEngine(CompiledPage partial, CompiledPage component) : ICompositeViewEngine, IRazorViewEngine
{
    internal IServiceProvider Services = null!;
    public IReadOnlyList<IViewEngine> ViewEngines => new IViewEngine[] { this };
    private ViewEngineResult Resolve(string name)
    {
        var compiled = name == "_LineagePartial" ? partial : name.EndsWith("Components/Lineage/Default", StringComparison.Ordinal) ? component : null;
        if (compiled == null) return ViewEngineResult.NotFound(name, Array.Empty<string>());
        var page = compiled.Create(); page.Path = compiled == partial ? "/Views/Shared/_LineagePartial.cshtml" : "/Views/Shared/Components/Lineage/Default.cshtml";
        return ViewEngineResult.Found(name, new RazorView(this, Services.GetRequiredService<IRazorPageActivator>(), Array.Empty<IRazorPage>(), page,
            HtmlEncoder.Default, Services.GetRequiredService<DiagnosticListener>()));
    }
    public ViewEngineResult FindView(ActionContext context, string viewName, bool isMainPage) => Resolve(viewName);
    public ViewEngineResult GetView(string? executingFilePath, string viewPath, bool isMainPage) => Resolve(viewPath);
    public RazorPageResult FindPage(ActionContext context, string pageName) => new(pageName, Array.Empty<string>());
    public RazorPageResult GetPage(string? executingFilePath, string pagePath) => new(pagePath, Array.Empty<string>());
    public string GetAbsolutePath(string? executingFilePath, string? pagePath) => pagePath ?? "";
}
