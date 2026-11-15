using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Html;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Razor.Hosting;
using Microsoft.AspNetCore.Razor.Runtime.TagHelpers;
using Microsoft.AspNetCore.Razor.TagHelpers;
using Trace.RuntimeWitness.RazorSpike;

namespace Trace.RuntimeWitness.RazorFixture;

public static class RenderControl
{
    internal static readonly TaskCompletionSource<bool> Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
    internal static readonly TaskCompletionSource<bool> Entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
    internal static readonly TaskCompletionSource<bool> KickoffReturned = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public static Task Wait { get { Entered.TrySetResult(true); return Release.Task; } }
}

[HtmlTargetElement("probe-output")]
public sealed class OutputTagHelper : TagHelper
{
    internal static int Calls;
    [MethodImpl(MethodImplOptions.NoInlining)]
    public override void Process(TagHelperContext context, TagHelperOutput output)
    {
        Interlocked.Increment(ref Calls);
        output.TagName="button"; output.Attributes.SetAttribute("data-origin","taghelper");
        output.Content.SetHtmlContent("same");
    }
}
[HtmlTargetElement("probe-identical")]
public sealed class IdenticalTagHelper : TagHelper
{
    [MethodImpl(MethodImplOptions.NoInlining)]
    public override void Process(TagHelperContext context, TagHelperOutput output)
    {
        output.TagName="button"; output.Attributes.SetAttribute("data-identical","same");
        output.Content.SetHtmlContent("same");
    }
}
[HtmlTargetElement("probe-suppress")]
public sealed class SuppressTagHelper : TagHelper
{
    internal static int Calls;
    [MethodImpl(MethodImplOptions.NoInlining)]
    public override async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
    {
        Interlocked.Increment(ref Calls);
        await output.GetChildContentAsync(); // Physical writes occur, final output is absent.
        output.SuppressOutput();
    }
}
[HtmlTargetElement("probe-async")]
public sealed class AsyncTagHelper : TagHelper
{
    internal static int Kickoffs, Completions;
    [MethodImpl(MethodImplOptions.NoInlining)]
    public override async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
    {
        Interlocked.Increment(ref Kickoffs);
        await Task.Yield();
        Interlocked.Increment(ref Completions);
        output.TagName="button"; output.Attributes.SetAttribute("data-origin","async-taghelper");
        output.Content.SetHtmlContent("same");
    }
}

public sealed class ProbeController : Controller
{
    [HttpGet("/render")] public IActionResult Index() => View();
    [HttpGet("/async-render")] public IActionResult Async() => new ProbeAsyncViewResult {
        ViewName="Async", ViewData=ViewData, TempData=TempData };
}

public sealed class ProbeAsyncViewResult : ViewResult
{
    // Independent fixture barrier: the real framework render invocation has
    // returned its pending Task. Do not select this shim as a native emitter.
    public override Task ExecuteResultAsync(ActionContext context)
    {
        var pending=base.ExecuteResultAsync(context);
        RenderControl.KickoffReturned.TrySetResult(true);
        return pending;
    }
}

[StructLayout(LayoutKind.Sequential)]
internal struct NativeEvent
{
    internal ulong Sequence, Invocation, Parent;
    internal uint Target, Thread, Phase, Outcome;
    internal PhysicalCall Convert() => new(Sequence,Invocation,Parent,Target,Thread,Phase,Outcome);
}
internal static class Native
{
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] internal static extern uint SpikeState();
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] internal static extern uint SpikeFault();
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] internal static extern uint SpikeFaultSite();
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] private static extern unsafe uint SpikeRead(NativeEvent* values,uint capacity);
    internal static void Load(string path)
    {
        var library=NativeLibrary.Load(path);
        NativeLibrary.SetDllImportResolver(typeof(Native).Assembly,(name,_,_)=>name=="TraceClrInvocationSpike"?library:IntPtr.Zero);
    }
    internal static unsafe PhysicalCall[] Read()
    {
        var values=new NativeEvent[8192];
        fixed(NativeEvent* pointer=values) return values.Take(checked((int)SpikeRead(pointer,8192))).Select(v=>v.Convert()).ToArray();
    }
}

internal static class Program
{
    private static int passed,failed;
    private static string stage="PIN_INVENTORY";
    private static readonly List<string> failures=new();
    private static readonly List<(MethodInfo Method,EmitterKind Kind)> pins=new();
    private static void Check(bool condition,string name) { if(condition) passed++; else { failed++; failures.Add(name); } }
    private static void Emit(object value) => Console.WriteLine(JsonSerializer.Serialize(value));
    private static string Hash(string path) { using var stream=File.OpenRead(path); return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant(); }
    private static void Pin(MethodInfo method,EmitterKind kind)
    {
        if(!pins.Any(p=>p.Method.Module.ModuleVersionId==method.Module.ModuleVersionId && p.Method.MetadataToken==method.MetadataToken)) pins.Add((method,kind));
    }
    private static void Method(Type type,string name,EmitterKind kind,params Type[] args)
        => Pin(type.GetMethod(name,BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,args,null)!,kind);
    private static void PopulatePins()
    {
        Method(typeof(RazorPageBase),"WriteLiteral",EmitterKind.LiteralWrite,typeof(string));
        Method(typeof(RazorPageBase),"WriteLiteral",EmitterKind.LiteralWrite,typeof(object));
        Method(typeof(RazorPageBase),"Write",EmitterKind.EncodedWrite,typeof(string));
        Method(typeof(RazorPageBase),"Write",EmitterKind.EncodedWrite,typeof(object));
        Method(typeof(HtmlString),"WriteTo",EmitterKind.RawContentWrite,typeof(TextWriter),typeof(HtmlEncoder));
        Method(typeof(TagHelperRunner),"RunAsync",EmitterKind.TagHelperRun,typeof(TagHelperExecutionContext));
        Method(typeof(OutputTagHelper),"Process",EmitterKind.TagHelperProcess,typeof(TagHelperContext),typeof(TagHelperOutput));
        Method(typeof(IdenticalTagHelper),"Process",EmitterKind.TagHelperProcess,typeof(TagHelperContext),typeof(TagHelperOutput));
        Method(typeof(SuppressTagHelper),"ProcessAsync",EmitterKind.TagHelperProcess,typeof(TagHelperContext),typeof(TagHelperOutput));
        Method(typeof(AsyncTagHelper),"ProcessAsync",EmitterKind.TagHelperProcess,typeof(TagHelperContext),typeof(TagHelperOutput));
        var buffer=typeof(Microsoft.AspNetCore.Mvc.ViewFeatures.HtmlHelper).Assembly.GetType("Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers.ViewBuffer",true)!;
        Method(buffer,"AppendHtml",EmitterKind.BufferAppend,typeof(string));
        Method(buffer,"AppendHtml",EmitterKind.BufferAppend,typeof(IHtmlContent));
        Method(buffer,"MoveTo",EmitterKind.BufferMove,typeof(IHtmlContentBuilder));
        Method(buffer,"WriteTo",EmitterKind.BufferWrite,typeof(TextWriter),typeof(HtmlEncoder));
        foreach(var item in new RazorCompiledItemLoader().LoadItems(typeof(Program).Assembly).OrderBy(p=>p.Identifier,StringComparer.Ordinal)) {
            var execute=item.Type.GetMethod("ExecuteAsync")!;
            Pin(execute,EmitterKind.PageKickoff);
            var state=execute.GetCustomAttribute<AsyncStateMachineAttribute>()?.StateMachineType;
            if(state!=null) Pin(state.GetMethod("MoveNext",BindingFlags.NonPublic|BindingFlags.Public|BindingFlags.Instance)!,EmitterKind.PageContinuation);
        }
    }
    private static IReadOnlyDictionary<uint,EmitterKind> Kinds() => pins.Select((p,i)=>new {Id=(uint)i+1,p.Kind}).ToDictionary(p=>p.Id,p=>p.Kind);
    private static async Task<int> Main(string[] args)
    {
        try {
            PopulatePins();
            if(args.Length==3 && args[0]=="--fixture") return await Fixture(args[1],args[2]);
            if(args.Length!=1) { Emit(new {state="NOT_RUN",code="RAZOR_NATIVE_PATH_REQUIRED"}); return 3; }
            return await Run(Path.GetFullPath(args[0]));
        } catch {
            Emit(new {state="FAIL",code="RAZOR_EMITTER_FIXTURE_FAILED",stage,passed,failed,failures,confirmedClaims=0,wrongConfirmed=0});
            return 1;
        }
    }
    private static async Task<int> Run(string profiler)
    {
        Check(pins.Count<=32 && pins.Count>=17,"loaded_exact_target_inventory");
        stage="COMPILER_SYMBOL_COVERAGE";
        var symbols=CompilerEmitterProbe.Read();
        Check(symbols.LiteralCalls>0,"actual_compiled_razor_literal_calls");
        Check(symbols.HiddenLiteralCalls>0,"stock_compiler_literal_calls_without_visible_source_span");
        Check(symbols.EncodedCalls>0 && symbols.SourceVisibleSequencePoints>0,"actual_compiled_dynamic_expression_source_sequence_points");
        Check(symbols.SourceVisibleEncodedCalls==0,"stock_compiler_write_call_does_not_inherit_expression_source_span");
        Check(symbols.LiteralCalls==symbols.HiddenLiteralCalls+symbols.SourceVisibleLiteralCalls,"compiler_symbol_inventory_complete");
        stage="NATIVE_PROFILES";
        string self=typeof(Program).Assembly.Location;
        using var nativeLock=new FileStream(profiler,FileMode.Open,FileAccess.Read,FileShare.Read);
        using var fixtureLock=new FileStream(self,FileMode.Open,FileAccess.Read,FileShare.Read);
        string nativeHash=Hash(profiler),fixtureHash=Hash(self);
        string exact=string.Join(",",pins.Select(p=>p.Method.Module.ModuleVersionId.ToString("D")+":"+p.Method.MetadataToken.ToString("x8")));
        var rows=new List<object>();
        foreach(string mode in new[]{"clean","wrong-page-mvid","dormant","fresh-clean"}) {
            var start=new ProcessStartInfo(Environment.GetEnvironmentVariable("TRACE_RW_DOTNET_EXE")??"dotnet") {
                UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true };
            start.ArgumentList.Add(self); start.ArgumentList.Add("--fixture"); start.ArgumentList.Add(mode); start.ArgumentList.Add(profiler);
            foreach(string key in new[]{"DOTNET_STARTUP_HOOKS","CORECLR_ENABLE_PROFILING","CORECLR_PROFILER","CORECLR_PROFILER_PATH","CORECLR_PROFILER_PATH_64","COR_ENABLE_PROFILING"}) start.Environment.Remove(key);
            if(mode!="dormant") {
                start.Environment["CORECLR_ENABLE_PROFILING"]="1";
                start.Environment["CORECLR_PROFILER"]="{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
                start.Environment["CORECLR_PROFILER_PATH_64"]=profiler;
            }
            start.Environment["TRACE_RW_SPIKE_TARGETS"]=mode=="wrong-page-mvid"?exact.Replace(typeof(Program).Module.ModuleVersionId.ToString("D"),Guid.NewGuid().ToString("D")):exact;
            start.Environment["COMPlus_ReadyToRun"]="0"; start.Environment["COMPlus_TieredCompilation"]="0";
            start.Environment["DOTNET_MODIFIABLE_ASSEMBLIES"]="";
            using var child=Process.Start(start)!;
            var output=child.StandardOutput.ReadToEndAsync(); var errors=child.StandardError.ReadToEndAsync();
            using var deadline=new CancellationTokenSource(45000);
            try { await child.WaitForExitAsync(deadline.Token); }
            catch { if(!child.HasExited) child.Kill(true); await child.WaitForExitAsync(); await Task.WhenAll(output,errors); throw; }
            string result=await output; await errors; // Discard framework stderr; no application/body persistence.
            using var doc=JsonDocument.Parse(result); var root=doc.RootElement;
            Check(child.ExitCode==0 && root.GetProperty("state").GetString()=="PASS","actual_profile_"+mode);
            passed+=root.GetProperty("passed").GetInt32(); failed+=root.GetProperty("failed").GetInt32();
            if(root.TryGetProperty("failures",out var details)) foreach(var detail in details.EnumerateArray()) failures.Add(mode+":"+detail.GetString());
            if(root.TryGetProperty("stage",out var childStage)) failures.Add(mode+":"+childStage.GetString());
            rows.Add(new {profile=mode,exit=child.ExitCode,state=root.GetProperty("state").GetString(),passed=root.GetProperty("passed").GetInt32(),failed=root.GetProperty("failed").GetInt32(),
                nativeState=root.TryGetProperty("nativeState",out var ns)?ns.GetInt32():-1,nativeFault=root.TryGetProperty("nativeFault",out var nf)?nf.GetInt32():-1,
                nativeFaultSite=root.TryGetProperty("nativeFaultSite",out var nfs)?nfs.GetInt32():-1,events=root.TryGetProperty("events",out var ne)?ne.GetInt32():-1});
        }
        Check(nativeHash==Hash(profiler) && fixtureHash==Hash(self),"artifacts_unchanged");
        Emit(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,profiles=rows,nativeSha256=nativeHash,fixtureSha256=fixtureHash,
            compilerSymbols=new {literalCalls=symbols.LiteralCalls,hiddenLiteralCalls=symbols.HiddenLiteralCalls,
                sourceVisibleLiteralCalls=symbols.SourceVisibleLiteralCalls,encodedCalls=symbols.EncodedCalls,sourceVisibleEncodedCalls=symbols.SourceVisibleEncodedCalls,
                sourceVisibleSequencePoints=symbols.SourceVisibleSequencePoints},
            observationScope="PHYSICAL_CLR_CALLS_ONLY",sourceClosure="NOT_PROVEN",outputLineage="NOT_PROVEN",parserLineage="NOT_PROVEN",productCapability="DISABLED",confirmedClaims=0,wrongConfirmed=0});
        return failed==0?0:1;
    }
    private static async Task<int> Fixture(string mode,string profiler)
    {
        stage="NATIVE_LOAD";
        Native.Load(profiler);
        var builder=WebApplication.CreateBuilder(new WebApplicationOptions {ApplicationName=typeof(Program).Assembly.GetName().Name});
        builder.Logging.ClearProviders(); builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddControllersWithViews();
        await using var app=builder.Build(); app.MapControllers();
        await app.StartAsync();
        try {
            string address=app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
            using var client=new HttpClient {Timeout=TimeSpan.FromSeconds(15)};
            // Independent actual HTTP response oracle, body stays in this method.
            stage="HTTP_RENDER";
            string body=await client.GetStringAsync(address+"/render");
            Check(body.Contains("data-origin=\"literal\""),"actual_literal_output");
            Check(body.Contains("data-origin=\"raw\""),"actual_raw_output");
            Check(body.Contains("data-origin=\"taghelper\""),"actual_custom_taghelper_output");
            Check(body.Split("<button data-identical=\"same\">same</button>").Length-1==3,"three_byte_identical_outputs_have_different_emitter_sources");
            Check(!body.Contains("data-origin=\"suppressed\""),"actual_suppressed_output_absent");
            Check(body.Split("data-origin=\"partial\"").Length-1==3,"actual_three_partial_occurrences");
            Check(body.IndexOf("data-origin=\"section\"",StringComparison.Ordinal)<body.IndexOf("data-origin=\"literal\"",StringComparison.Ordinal),"actual_layout_reorders_section_before_body");
            Check(OutputTagHelper.Calls==1 && SuppressTagHelper.Calls==1,"independent_helper_bodies_executed");
            stage="NATIVE_SNAPSHOT";
            var before=Native.Read();
            var pending=client.GetStringAsync(address+"/async-render");
            stage="ASYNC_ENTERED";
            await Task.WhenAll(RenderControl.Entered.Task,RenderControl.KickoffReturned.Task).WaitAsync(TimeSpan.FromSeconds(10));
            Check(!pending.IsCompleted,"actual_async_render_still_pending");
            var during=Native.Read();
            if(mode=="clean" || mode=="fresh-clean") {
                var observation=RazorPhysicalSubtree.Read(before,Kinds(),Native.SpikeState()==1,Native.SpikeFault());
                Check(observation.Valid,"native_physical_tree_complete");
                Check(observation.State=="OBSERVED" && observation.Scope=="PHYSICAL_CLR_CALLS_ONLY","physical_observation_not_source_authority");
                Check(observation.Calls(EmitterKind.PageKickoff).Length==5,"actual_index_three_partials_and_layout_calls");
                var partial=new RazorCompiledItemLoader().LoadItems(typeof(Program).Assembly).Single(p=>p.Identifier=="/Views/Shared/_Repeated.cshtml").Type.GetMethod("ExecuteAsync")!;
                uint partialTarget=(uint)pins.FindIndex(p=>p.Method.Module.ModuleVersionId==partial.Module.ModuleVersionId && p.Method.MetadataToken==partial.MetadataToken)+1;
                var loops=before.Where(p=>p.Target==partialTarget && p.Phase==1).ToArray();
                Check(loops.Length==3 && loops.Select(p=>p.Invocation).Distinct().Count()==3,"native_same_partial_three_distinct_occurrences");
                Check(observation.Calls(EmitterKind.LiteralWrite).Length>0,"actual_literal_calls_observed");
                Check(observation.Calls(EmitterKind.TagHelperProcess).Length==3,"actual_custom_helper_calls_observed");
                Check(observation.Calls(EmitterKind.RawContentWrite).Length>0,"actual_raw_content_write_observed");
                Check(observation.Calls(EmitterKind.BufferAppend).Length>0,"actual_view_buffer_appends_observed");
                Check(observation.Calls(EmitterKind.BufferMove).Length>0,"actual_buffer_moves_observed");
                var helper=observation.Calls(EmitterKind.TagHelperProcess).FirstOrDefault(p=>observation.Descendants(p.Invocation).Any(v=>v.Kind==EmitterKind.LiteralWrite));
                Check(helper!=null,"suppressed_child_literal_exists_in_physical_subtree");
                Check(!body.Contains("data-origin=\"suppressed\""),"physical_literal_does_not_imply_final_response_segment");
                var waiting=RazorPhysicalSubtree.Read(during,Kinds(),Native.SpikeState()==1,Native.SpikeFault());
                Check(waiting.Valid,"async_kickoff_physical_tree_can_be_balanced_before_completion");
                Check(waiting.Count>observation.Count && !pending.IsCompleted,"balanced_physical_records_do_not_prove_render_lifetime");
                if(before.Length>4) Mutations(before);
                else Check(false,"actual_native_events_required_for_mutations");
            } else if(mode=="wrong-page-mvid") {
                var observation=RazorPhysicalSubtree.Read(before,Kinds(),Native.SpikeState()==1,Native.SpikeFault());
                Check(observation.Calls(EmitterKind.PageKickoff).Length==0,"wrong_page_pin_does_not_match_actual_page");
                Check(observation.Calls(EmitterKind.TagHelperProcess).Length==0,"wrong_fixture_pin_does_not_match_helper_body");
                Check(observation.Calls(EmitterKind.LiteralWrite).Length>0,"independent_framework_literal_observations_preserved");
            } else {
                Check(Native.SpikeState()==0 && before.Length==0,"dormant_profiler_no_observations");
                Check(!RazorPhysicalSubtree.Read(before,Kinds(),false,0).Valid,"missing_producer_fail_closed");
            }
            RenderControl.Release.TrySetResult(true);
            stage="ASYNC_COMPLETION";
            string asyncBody=await pending;
            Check(asyncBody.Contains("data-origin=\"async-literal\"") && asyncBody.Contains("data-origin=\"async-taghelper\""),"actual_async_render_final_output");
            Check(AsyncTagHelper.Kickoffs==1 && AsyncTagHelper.Completions==1,"actual_async_helper_bodies");
            var final=Native.Read();
            if(mode=="clean" || mode=="fresh-clean") {
                var tree=RazorPhysicalSubtree.Read(final,Kinds(),Native.SpikeState()==1,Native.SpikeFault());
                Check(tree.Valid,"final_physical_records_valid");
                Check(tree.Count>during.Length/2,"actual_continuation_new_physical_calls");
                Check(tree.Calls(EmitterKind.PageContinuation).Any(p=>p.Parent==0),"async_page_continuation_has_no_kickoff_parent");
            }
            Emit(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,nativeState=Native.SpikeState(),nativeFault=Native.SpikeFault(),nativeFaultSite=Native.SpikeFaultSite(),events=final.Length,confirmedClaims=0,wrongConfirmed=0});
            return failed==0?0:1;
        } finally { RenderControl.Release.TrySetResult(true); await app.StopAsync(); }
    }
    private static void Mutations(PhysicalCall[] actual)
    {
        var kinds=Kinds();
        void Reject(PhysicalCall[] rows,string name) {
            var result=RazorPhysicalSubtree.Read(rows,kinds,true,0);
            Check(!result.Valid && result.Count==0 && result.State=="UNVERIFIED",name);
        }
        Check(actual.Length>4,"mutation_real_event_inventory");
        Reject(actual.Skip(1).ToArray(),"native_sequence_gap_rejected");
        Reject(actual.Concat(new[]{actual[0]}).ToArray(),"native_replay_rejected");
        Reject(actual.Take(actual.Length-1).ToArray(),"native_incomplete_pair_rejected");
        var bad=(PhysicalCall[])actual.Clone(); var first=bad[0];
        bad[0]=new(first.Sequence,first.Invocation,99,first.Target,first.Thread,first.Phase,first.Outcome);
        Reject(bad,"native_foreign_parent_rejected");
        bad=(PhysicalCall[])actual.Clone(); bad[0]=new(first.Sequence,first.Invocation,first.Parent,99,first.Thread,first.Phase,first.Outcome);
        Reject(bad,"native_unknown_target_rejected");
        Check(!RazorPhysicalSubtree.Read(actual,kinds,true,5).Valid,"native_sticky_fault_rejected");
        Check(!RazorPhysicalSubtree.Read(actual,kinds,false,0).Valid,"native_closed_epoch_rejected");
        Check(RazorPhysicalSubtree.Read(actual,kinds,true,0).Valid,"independent_complete_observation_survives_bad_copy");
        var stopIndex=Array.FindIndex(actual,p=>p.Phase==2);
        var stop=actual[stopIndex];
        bad=(PhysicalCall[])actual.Clone();
        bad[stopIndex]=new(stop.Sequence,stop.Invocation+10000,stop.Parent,stop.Target,stop.Thread,stop.Phase,stop.Outcome);
        Reject(bad,"native_foreign_stop_occurrence_rejected");
        bad=(PhysicalCall[])actual.Clone();
        bad[stopIndex]=new(stop.Sequence,stop.Invocation,stop.Parent,stop.Target,stop.Thread+100000,stop.Phase,stop.Outcome);
        Reject(bad,"native_cross_thread_stop_rejected");
        bad=(PhysicalCall[])actual.Clone();
        bad[0]=new(first.Sequence,first.Invocation,first.Parent,first.Target,0,first.Phase,first.Outcome);
        Reject(bad,"native_missing_thread_rejected");
        bad=(PhysicalCall[])actual.Clone();
        bad[0]=new(first.Sequence,first.Invocation,first.Parent,first.Target,first.Thread,first.Phase,1);
        Reject(bad,"native_start_with_stop_outcome_rejected");
        Reject(new PhysicalCall[8193],"native_event_capacity_rejected");
        var depth=new List<PhysicalCall>();
        for(ulong i=1;i<=65;i++) depth.Add(new(i,i,i-1,first.Target,first.Thread,1,0));
        for(ulong i=65;i>0;i--) depth.Add(new((ulong)depth.Count+1,i,i-1,first.Target,first.Thread,2,0));
        Reject(depth.ToArray(),"native_stack_depth_capacity_rejected");
        var manyThreads=new List<PhysicalCall>();
        for(uint i=1;i<=65;i++) {
            manyThreads.Add(new((ulong)manyThreads.Count+1,i,0,first.Target,i*1000,1,0));
            manyThreads.Add(new((ulong)manyThreads.Count+1,i,0,first.Target,i*1000,2,0));
        }
        Reject(manyThreads.ToArray(),"native_thread_capacity_rejected");
    }
}
