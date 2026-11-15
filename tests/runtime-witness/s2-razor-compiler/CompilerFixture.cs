using System.Collections.Immutable;
using System.Reflection;
using System.Runtime.Loader;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Rendering;
using Microsoft.AspNetCore.Mvc.ViewFeatures;
using Microsoft.AspNetCore.Razor.Language;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Razor.TagHelpers;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.AspNetCore.Html;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal sealed class CompilerBoundaryException(string code) : Exception { internal string Code => code; }
internal sealed record CompiledPage(Assembly Assembly, Type Type, ImmutableArray<EmitterSite> Sites, string Generated, string Source, byte[] Image)
{
    internal GeneratedBuildOutput? BuildOutput { get; init; }
    internal SourceArtifactBinding? Binding { get; init; }
    internal RazorPage Create(object? model = null)
    {
        var page = (RazorPage)Activator.CreateInstance(Type)!;
        ViewDataDictionary data;
        if (model is AwaitModel awaitModel) data = new ViewDataDictionary<AwaitModel>(new EmptyModelMetadataProvider(), new ModelStateDictionary()) { Model = awaitModel };
        else if (model is ThrowModel throwModel) data = new ViewDataDictionary<ThrowModel>(new EmptyModelMetadataProvider(), new ModelStateDictionary()) { Model = throwModel };
        else data = new ViewDataDictionary<object>(new EmptyModelMetadataProvider(), new ModelStateDictionary());
        page.ViewContext = new ViewContext { Writer = new StringWriter(), ViewData = data,
            HttpContext = new DefaultHttpContext { RequestServices = FixtureCompiler.Services } };
        Type.GetProperty("ViewData")!.SetValue(page, data);
        page.HtmlEncoder = HtmlEncoder.Default;
        return page;
    }
    internal void Register()
    {
        if (Binding is { } binding) EmitterRuntime.RegisterBound(binding, Assembly, Source, Sites);
        else EmitterRuntime.Register(Assembly, Sites);
    }
}

internal static class FixtureCompiler
{
    private sealed class ViewSourceItem(string source, string path) : RazorProjectItem
    {
        public override string BasePath => "/";
        public override string FilePath => path;
        public override string PhysicalPath => path;
        public override string RelativePhysicalPath => path.TrimStart('/');
        public override bool Exists => true;
        public override Stream Read() => new MemoryStream(new System.Text.UTF8Encoding(false, true).GetBytes(source), writable: false);
    }
    private static int serial;
    internal static readonly ServiceProvider Services = new ServiceCollection().AddLogging().AddControllersWithViews().Services.BuildServiceProvider();
    private static readonly MetadataReference[] references = ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!)
        .Split(Path.PathSeparator).Append(typeof(EmitterRuntime).Assembly.Location).Distinct()
        .Select(p => MetadataReference.CreateFromFile(p)).ToArray();

    internal static CompiledPage Build(string source, bool instrument = true, string? deterministicName = null,
        string viewPath = "/Views/CompilerFixture.cshtml")
    {
        var pass = new SourceEmitterPass();
        var engine = RazorProjectEngine.Create(RazorConfiguration.Default, RazorProjectFileSystem.Create("."), builder => {
            Microsoft.AspNetCore.Mvc.Razor.Extensions.RazorExtensions.Register(builder);
            if (instrument) builder.Features.Add(pass);
        });
        var metadataCompilation = CSharpCompilation.Create("DescriptorProbe", references: references,
            options: new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        var descriptors = new TagHelperDescriptorProviderContext(metadataCompilation,
            metadataCompilation.GetAssemblyOrModuleSymbol(references.Single(r=>r.Display==typeof(FixtureCompiler).Assembly.Location))!);
        new Microsoft.CodeAnalysis.Razor.DefaultTagHelperDescriptorProvider().Execute(descriptors);
        var document = engine.Process(RazorSourceDocument.ReadFrom(new ViewSourceItem(source, viewPath)), "mvc",
            ImmutableArray<RazorSourceDocument>.Empty, descriptors.Results.ToArray());
        var generated = document.GetCSharpDocument();
        if (generated.Diagnostics.Any(d => d.Severity == RazorDiagnosticSeverity.Error)) throw new CompilerBoundaryException("RAZOR_DIAGNOSTICS");
        if (instrument && (pass.Invalid || pass.Sites.Count == 0)) throw new CompilerBoundaryException("SOURCE_REGIONS_UNVERIFIED");
        var tree = CSharpSyntaxTree.ParseText(generated.Text);
        var compilation = CSharpCompilation.Create(deterministicName ?? "CompilerFixture" + Interlocked.Increment(ref serial), [tree], references,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, optimizationLevel: OptimizationLevel.Release, deterministic: true));
        if (compilation.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error)) throw new CompilerBoundaryException("CSHARP_DIAGNOSTICS");
        if (instrument && !GeneratedCallsiteVerifier.Verify(compilation.GetSemanticModel(tree), pass.Sites))
            throw new CompilerBoundaryException("GENERATED_CALLSITE_UNVERIFIED");
        using var image = new MemoryStream();
        if (!compilation.Emit(image).Success) throw new CompilerBoundaryException("EMIT_FAILED");
        image.Position = 0;
        var buildOutput = instrument ? GeneratedBuildOutput.Capture(image.ToArray(), pass.Sites, source) : null;
        var assembly = (deterministicName == null ? AssemblyLoadContext.Default : new AssemblyLoadContext(null, isCollectible: false)).LoadFromStream(image);
        var pageType = assembly.GetTypes().Single(t => !t.IsAbstract && typeof(RazorPage).IsAssignableFrom(t));
        return new(assembly, pageType, pass.Sites.ToImmutableArray(), generated.Text.ToString(), source, image.ToArray()) { BuildOutput = buildOutput };
    }
    internal static bool VerifyMutation(CompiledPage page, string generated, IReadOnlyList<EmitterSite>? sites = null)
    {
        var tree = CSharpSyntaxTree.ParseText(generated);
        var compilation = CSharpCompilation.Create("Mutation", [tree], references,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        return !compilation.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error) &&
            GeneratedCallsiteVerifier.Verify(compilation.GetSemanticModel(tree), sites ?? page.Sites);
    }
}

public sealed class AwaitModel
{
    public readonly TaskCompletionSource<bool> Entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public readonly TaskCompletionSource<string> Completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public Task<string> Wait { get { Entered.TrySetResult(true); return Completion.Task; } }
}
public sealed class ThrowModel
{
    public int Calls;
    public string Fail() { Calls++; throw new FixtureExpressionException(); }
}
public sealed class FixtureExpressionException : Exception { }

public sealed class PartialFailureContent : IHtmlContent
{
    public void WriteTo(TextWriter writer, HtmlEncoder encoder)
    {
        writer.Write("partial");
        throw new FixtureExpressionException();
    }
}

public static class SinkSwitch
{
    public static string Change(RazorPageBase page)
    {
        page.ViewContext.Writer = new StringWriter();
        return "switched";
    }
    public static string HiddenRoundTrip(RazorPageBase page)
    {
        var original = page.ViewContext.Writer;
        page.ViewContext.Writer = new StringWriter();
        page.WriteLiteral("discarded");
        page.ViewContext.Writer = original;
        return "";
    }
}

[HtmlTargetElement("compiler-identical")]
public sealed class CompilerIdenticalHelper : TagHelper
{
    public override void Process(TagHelperContext context, TagHelperOutput output)
    {
        output.TagName = "button"; output.Content.SetHtmlContent("same");
    }
}
[HtmlTargetElement("compiler-hidden-process")]
public sealed class CompilerHiddenProcessHelper : TagHelper
{
    public static int HiddenCalls;
    public new void Process(TagHelperContext context, TagHelperOutput output) => HiddenCalls++;
}
[HtmlTargetElement("compiler-suppress")]
public sealed class CompilerSuppressHelper : TagHelper
{
    public static int ChildRendered;
    public override async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
    {
        await output.GetChildContentAsync();
        Interlocked.Increment(ref ChildRendered);
        output.SuppressOutput();
    }
}

[HtmlTargetElement("compiler-forward")]
public sealed class CompilerForwardHelper : TagHelper
{
    public override async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
    {
        output.TagName = null;
        output.Content.SetHtmlContent(await output.GetChildContentAsync());
    }
}

public static class StoredBuffer
{
    public static IHtmlContent? Current;
}
[HtmlTargetElement("compiler-store")]
public sealed class CompilerStoreHelper : TagHelper
{
    public override async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
    {
        StoredBuffer.Current = await output.GetChildContentAsync();
        output.SuppressOutput();
    }
}
