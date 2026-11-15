using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Razor.Hosting;
using Microsoft.AspNetCore.Razor.TagHelpers;
using Trace.RuntimeWitness.CompilerFixture;
using Trace.RuntimeWitness.CompilerSpike;

[HtmlTargetElement("native-sync-helper")]
public sealed class NativeSyncHelper : TagHelper
{
    public override void Init(TagHelperContext context) { }
    public override void Process(TagHelperContext context, TagHelperOutput output) => output.Content.SetHtmlContent("fixture");
}
[HtmlTargetElement("native-async-helper")]
public sealed class NativeAsyncHelper : TagHelper
{
    public override async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
    { await Task.Yield(); output.SuppressOutput(); }
}
public sealed class NativeThrowInitHelper : TagHelper
{
    public override void Init(TagHelperContext context) => throw new InvalidOperationException("G8_FIXTURE_INIT_EXCEPTION");
}
public sealed class NativeBlockingInitHelper : TagHelper
{
    internal static readonly CountdownEvent Entered = new(2);
    internal static readonly ManualResetEventSlim Release = new(false);
    public override void Init(TagHelperContext context) { Entered.Signal(); Release.Wait(TimeSpan.FromSeconds(10)); }
}

internal static class HelperInvocationTests
{
    private static int passed, failed;
    private static readonly List<string> failures = [];
    private static void Check(bool value, string code) { if (value) passed++; else { failed++; failures.Add(code); } }
    private static MethodInfo Method(Type type, string name) => type.GetMethod(name)!;
    private static string Subject(MethodInfo method) => method.Module.ModuleVersionId.ToString("D") + ":" + method.MetadataToken.ToString("x8");
    private static object Summary() => new { state = failed == 0 ? "PASS" : "FAIL", passed, failed, failures,
        confirmedClaims = 0, wrongConfirmed = 0, sourceClosure = "UNVERIFIED", outputLineage = "UNVERIFIED",
        parserLineage = "UNVERIFIED", helperLineage = "UNVERIFIED", productCapability = "DISABLED" };
    internal static async Task<int> Run(string native, string output)
    {
        native = Path.GetFullPath(native); output = Path.GetFullPath(output);
        using var nativePin = new FileStream(native, FileMode.Open, FileAccess.Read, FileShare.Read);
        using var fixturePin = new FileStream(typeof(Program).Assembly.Location, FileMode.Open, FileAccess.Read, FileShare.Read);
        var methods = NativeHelperInvocation.Anchors.Concat(new[] {
            Method(typeof(NativeSyncHelper), "Init"), Method(typeof(NativeSyncHelper), "Process"),
            Method(typeof(TagHelper), "Init"), Method(typeof(TagHelper), "ProcessAsync"),
            Method(typeof(NativeThrowInitHelper), "Init"), Method(typeof(NativeBlockingInitHelper), "Init") }).Distinct().ToArray();
        var rows = new List<object>();
        foreach (string mode in new[] { "clean", "missing-method", "missing-anchor", "dormant", "concurrent", "exception", "fault", "fresh" }) {
            var start = new ProcessStartInfo(Environment.GetEnvironmentVariable("TRACE_RW_DOTNET_EXE") ?? Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet") {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
            foreach (string arg in new[] { typeof(Program).Assembly.Location, "--g8-native-helper-child", native, output, mode }) start.ArgumentList.Add(arg);
            foreach (string key in start.Environment.Keys.Where(k => k.StartsWith("TRACE_RW_SPIKE_", StringComparison.Ordinal) ||
                k.StartsWith("CORECLR_", StringComparison.Ordinal) || k.StartsWith("COR_", StringComparison.Ordinal) || k == "DOTNET_STARTUP_HOOKS").ToArray())
                start.Environment.Remove(key);
            if (mode != "dormant") {
                start.Environment["CORECLR_ENABLE_PROFILING"] = "1";
                start.Environment["CORECLR_PROFILER"] = "{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
                start.Environment["CORECLR_PROFILER_PATH_64"] = native;
            }
            start.Environment["TRACE_RW_SPIKE_CALLSITE"] = "1";
            start.Environment["TRACE_RW_SPIKE_CALLSITE_EXACT"] = "1";
            start.Environment["TRACE_RW_SPIKE_TARGETS"] = string.Join(",", methods.Where(m =>
                mode != "missing-method" || m != Method(typeof(NativeSyncHelper), "Process")).Where(m =>
                mode != "missing-anchor" || !NativeHelperInvocation.Anchors.Contains(m)).Select(Subject));
            start.Environment["COMPlus_ReadyToRun"] = "0"; start.Environment["COMPlus_TieredCompilation"] = "0";
            using var child = Process.Start(start)!;
            var stdout = child.StandardOutput.ReadToEndAsync(); var stderr = child.StandardError.ReadToEndAsync();
            try { await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(50)); }
            catch { child.Kill(entireProcessTree: true); await child.WaitForExitAsync(); throw; }
            var json = await stdout; var errors = await stderr;
            File.WriteAllText(Path.Combine(output, mode + ".json"), json, new UTF8Encoding(false));
            // The child writes only identity/code summaries; raw stderr can contain
            // arbitrary runtime text, so retain only its presence/exit here.
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            bool valid = child.ExitCode == 0 && errors.Length == 0 && root.GetProperty("failed").GetInt32() == 0;
            Check(valid, "G8_NATIVE_HELPER_CHILD_" + mode.ToUpperInvariant());
            if (valid) passed += root.GetProperty("passed").GetInt32();
            rows.Add(new { mode, exit = child.ExitCode, stderrPresent = errors.Length != 0,
                passed = root.GetProperty("passed").GetInt32(), failed = root.GetProperty("failed").GetInt32() });
        }
        var result = new { summary = Summary(), rows, nativeSha256 = Convert.ToHexString(SHA256.HashData(nativePin)).ToLowerInvariant(),
            fixtureSha256 = Convert.ToHexString(SHA256.HashData(fixturePin)).ToLowerInvariant() };
        Console.WriteLine(JsonSerializer.Serialize(result)); return failed == 0 ? 0 : 1;
    }
    internal static async Task<int> Child(string native, string output, string mode)
    {
        NativeHelperInvocation.Enable(native);
        var context = new TagHelperContext([], new Dictionary<object, object>(), "fixture");
        if (mode == "exception") {
            try { NativeHelperInvocation.InvokeInit(new NativeThrowInitHelper(), context); Check(false, "G8_NATIVE_EXCEPTION_PROPAGATES"); }
            catch (InvalidOperationException e) { Check(e.Message == "G8_FIXTURE_INIT_EXCEPTION", "G8_NATIVE_EXCEPTION_PROPAGATES"); }
            Console.WriteLine(JsonSerializer.Serialize(Summary())); return failed == 0 ? 0 : 1;
        }
        if (mode == "concurrent") {
            var one = Task.Run(() => NativeHelperInvocation.InvokeInit(new NativeBlockingInitHelper(), context));
            var two = Task.Run(() => NativeHelperInvocation.InvokeInit(new NativeBlockingInitHelper(), context));
            Check(NativeBlockingInitHelper.Entered.Wait(TimeSpan.FromSeconds(10)), "G8_NATIVE_TWO_ACTUAL_WRAPPERS_ENTERED");
            NativeBlockingInitHelper.Release.Set();
            var observations = await Task.WhenAll(one, two);
            Check(observations.All(o => o.State == "UNVERIFIED"), "G8_NATIVE_CONCURRENT_ANCHOR_NO_INVOCATION_SWAP");
        }
        else {
            var helper = new NativeSyncHelper();
            var init = NativeHelperInvocation.InvokeInit(helper, context);
            var result = new TagHelperOutput("native-sync-helper", [], (_, _) => Task.FromResult<TagHelperContent>(new DefaultTagHelperContent()));
            await NativeHelperInvocation.InvokeProcess(helper, context, result, out var process);
            bool positive = mode is "clean" or "fresh" or "fault";
            Check(result.Content.GetContent() == "fixture", "G8_NATIVE_ACTUAL_OUTPUT_PRESERVED");
            Check(init.State == (positive || mode == "missing-method" ? "PROVEN" : "UNVERIFIED"), "G8_NATIVE_INIT_EXPECTED_SCOPE");
            Check(process.State == (positive ? "PROVEN" : "UNVERIFIED"), "G8_NATIVE_PROCESS_EXPECTED_SCOPE");
            Check(!process.ProducerAuthenticated && !process.DependencyClosureCertified && !process.OutputClosureCertified,
                "G8_NATIVE_SYNC_NOT_FULL_HOST_HELPER_CERTIFICATE");
            if (positive) {
                Check(NativeHelperInvocation.Recheck(init)?.State == "PROVEN" && NativeHelperInvocation.Recheck(process)?.State == "PROVEN",
                    "G8_NATIVE_CLOSED_WRAPPER_LIVE_NATIVE_HISTORY");
                Check(NativeHelperInvocation.Recheck(process with { }) is { State: "UNVERIFIED", Methods.IsEmpty: true },
                    "G8_NATIVE_COPIED_RECEIPT_NO_PRIVATE_ISSUANCE");
                Check(init.Methods.Length == 1 && process.Methods.Length == 2 &&
                    process.Methods[1].Parent == process.Methods[0].Invocation &&
                    process.Methods[1].StartSequence > process.Methods[0].StartSequence &&
                    process.Methods[1].StopSequence < process.Methods[0].StopSequence,
                    "G8_NATIVE_FRAMEWORK_PROCESS_ACTUAL_PARENT_LIFETIMES");
                Check(process.Methods[1].Method == new HelperMethodSubject(typeof(NativeSyncHelper).Module.ModuleVersionId,
                    Method(typeof(NativeSyncHelper), "Process").MetadataToken), "G8_NATIVE_ACTUAL_HELPER_METHOD_IDENTITY");
                var asyncOutput = new TagHelperOutput("native-async-helper", [], (_, _) => Task.FromResult<TagHelperContent>(new DefaultTagHelperContent()));
                await NativeHelperInvocation.InvokeProcess(new NativeAsyncHelper(), context, asyncOutput, out var asyncRow);
                Check(asyncRow is { State: "UNVERIFIED", Code: "G8_HELPER_NATIVE_ASYNC_CONTINUATION_UNSUPPORTED", Methods.IsEmpty: true } &&
                    asyncOutput.TagName == null, "G8_NATIVE_ASYNC_SUPPRESSION_RETAINS_OUTPUT_NO_SYNC_CERTIFICATE");
            }
        }
        if (mode is "clean" or "fresh" or "concurrent" or "fault") await Render(output, mode);
        Console.WriteLine(JsonSerializer.Serialize(Summary())); return failed == 0 ? 0 : 1;
    }
    private static async Task Render(string output, string mode)
    {
        string view = Path.Combine(output, mode + ".cshtml"), import = Path.Combine(output, mode + "-import.cshtml"), image = Path.Combine(output, mode + ".dll");
        File.WriteAllText(view, "<b>literal</b><native-sync-helper></native-sync-helper>", new UTF8Encoding(false));
        File.WriteAllText(import, "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@addTagHelper *, " + typeof(NativeSyncHelper).Assembly.GetName().Name + "\n", new UTF8Encoding(false));
        using var build = OwnedRazorBuild.CompileWithOwnedHelpers(view, [import]); File.WriteAllBytes(image, build.Image);
        using var binding = build.LoadPinned(image);
        var item = new RazorCompiledItemLoader().LoadItems(binding.Assembly).Single();
        var compiled = new CompiledPage(binding.Assembly, item.Type, build.Sites, "", build.Source, build.Image) { Binding = binding };
        EmitterRuntime.Reset(); compiled.Register();
        var one = compiled.Create(); await one.ExecuteAsync();
        var two = compiled.Create(); await two.ExecuteAsync();
        var rows = RazorHelperLineage.Read();
        Check(one.Output.ToString() == two.Output.ToString() && one.Output.ToString().Contains("fixture"), "G8_NATIVE_OWNED_BUILD_TWO_ACTUAL_RENDERS_OUTPUT");
        Check(rows.Length == 2 && rows.All(r => r is { Closed: true, Fault: false, Executions.Length: 1 } &&
            r.Executions[0].NativeInit?.State == "PROVEN" && r.Executions[0].NativeProcess?.State == "PROVEN"),
            "G8_NATIVE_TWO_ACTUAL_EMITTERS_CAPTURE_SELECTED_INVOCATIONS");
        Check(rows.Select(r => r.Executions[0].NativeInit!.Methods[0].Invocation).Distinct().Count() == 2 &&
            rows.Select(r => r.Executions[0].NativeProcess!.Methods[0].Invocation).Distinct().Count() == 2,
            "G8_NATIVE_SAME_VIEW_RENDER_NO_INVOCATION_REUSE");
        Check(binding.ReadBuild()?.SourceClosure == "UNVERIFIED" && rows.All(r =>
            r.TypeBinding == "COMPILER_METADATA_AND_RUNTIME_TYPE_IDENTITY_ONLY"), "G8_NATIVE_BUILD_HOST_PRODUCT_CLOSURE_REMAINS_UNVERIFIED");
        if (mode == "fault") {
            var weak = UnloadProbe(build.Image);
            for (int i = 0; i < 12 && weak.IsAlive; i++) { GC.Collect(); GC.WaitForPendingFinalizers(); GC.Collect(); }
            Check(!weak.IsAlive, "G8_NATIVE_ACTUAL_MODULE_UNLOADED");
            var invalidated = RazorHelperLineage.Read();
            Check(invalidated.Length == 2 && invalidated.All(r => r.Executions.All(e =>
                e.NativeInit is { State: "UNVERIFIED", Methods.IsEmpty: true } &&
                e.NativeProcess is { State: "UNVERIFIED", Methods.IsEmpty: true })), "G8_NATIVE_RETAINED_HELPER_ROWS_REVOKED_AFTER_NATIVE_UNLOAD");
            Check(rows.All(r => r.Executions.All(e => NativeHelperInvocation.Recheck(e.NativeInit)?.State == "UNVERIFIED" &&
                NativeHelperInvocation.Recheck(e.NativeProcess)?.State == "UNVERIFIED")), "G8_NATIVE_RETAINED_SNAPSHOTS_REVOKED_NO_REVIVAL");
        }
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static WeakReference UnloadProbe(byte[] image)
    {
        var context = new AssemblyLoadContext(null, isCollectible: true);
        using var stream = new MemoryStream(image, false); _ = context.LoadFromStream(stream);
        var weak = new WeakReference(context); context.Unload(); return weak;
    }
}
