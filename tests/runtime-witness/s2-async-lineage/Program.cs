using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace AsyncLineageFixture;
[StructLayout(LayoutKind.Sequential)]
struct Invocation { internal ulong Sequence,Id,Parent;internal uint Target,Thread,Phase,Outcome; }
[StructLayout(LayoutKind.Sequential)]
struct Lineage { internal Invocation Event;internal ulong Owner,Box;internal uint Relation,Epoch; }
[StructLayout(LayoutKind.Sequential)]
struct CallsiteFrame { internal Guid Mvid;internal uint Token,Offset,Flags,Reserved; }
sealed record CallsiteSample(uint Code,uint Count,CallsiteFrame[] Frames);
[StructLayout(LayoutKind.Sequential)]
struct Dispatch {internal ulong Invocation;internal uint Code,Count;internal CallsiteFrame First,Second,Third,Fourth;}
static class Native
{
    [DllImport("kernel32.dll")] internal static extern uint GetCurrentThreadId();
    [DllImport("TraceClrInvocationSpike",CallingConvention=CallingConvention.Cdecl)]
    static extern uint SpikeCallsite([Out] CallsiteFrame[] frames,uint capacity,uint requested,out uint count);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate uint StateDelegate();
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate uint ReadDelegate(IntPtr pointer,uint capacity);
    static StateDelegate state=null!,fault=null!,asyncState=null!,asyncFault=null!,gcCount=null!,gcMoves=null!,gcRetired=null!,boundsResult=null!,boundsCount=null!,generationCount=null!;static ReadDelegate read=null!,dispatchRead=null!;
    internal static void Load(string path) {
        var dll=NativeLibrary.Load(path);
        NativeLibrary.SetDllImportResolver(typeof(Native).Assembly,(name,_,_)=>name=="TraceClrInvocationSpike"?dll:IntPtr.Zero);
        T Bind<T>(string name) where T:Delegate=>Marshal.GetDelegateForFunctionPointer<T>(NativeLibrary.GetExport(dll,name));
        state=Bind<StateDelegate>("SpikeState");fault=Bind<StateDelegate>("SpikeFault");
        asyncState=Bind<StateDelegate>("SpikeAsyncState");asyncFault=Bind<StateDelegate>("SpikeAsyncFault");read=Bind<ReadDelegate>("SpikeAsyncRead");
        gcCount=Bind<StateDelegate>("SpikeAsyncGcCount");gcMoves=Bind<StateDelegate>("SpikeAsyncGcMoves");gcRetired=Bind<StateDelegate>("SpikeAsyncGcRetired");
        generationCount=Bind<StateDelegate>("SpikeAsyncGenerationCount");
        boundsResult=Bind<StateDelegate>("SpikeAsyncBoundsResult");boundsCount=Bind<StateDelegate>("SpikeAsyncBoundsCount");
        dispatchRead=Bind<ReadDelegate>("SpikeAsyncDispatchRead");
    }
    internal static uint State=>state();internal static uint Fault=>fault?.Invoke()??0;
    internal static uint AsyncState=>asyncState();internal static uint AsyncFault=>asyncFault?.Invoke()??0;
    internal static uint GenerationCount=>generationCount();internal static uint BoundsResult=>boundsResult();internal static uint BoundsCount=>boundsCount();
    internal static uint GcCount=>gcCount();internal static uint GcMoves=>gcMoves();internal static uint GcRetired=>gcRetired();
    [MethodImpl(MethodImplOptions.NoInlining)] internal static CallsiteSample Capture() {
        var frames=new CallsiteFrame[2];uint code=SpikeCallsite(frames,2,2,out uint count);
        return new(code,count,frames);
    }
    internal static Lineage[] Read(uint capacity=8192) {
        var memory=Marshal.AllocHGlobal(8192*64);
        try {uint count=read(memory,capacity);return Enumerable.Range(0,(int)count).Select(i=>Marshal.PtrToStructure<Lineage>(IntPtr.Add(memory,i*64))).ToArray();}
        finally {Marshal.FreeHGlobal(memory);}
    }
    internal static Dispatch[] Dispatches() {
        var memory=Marshal.AllocHGlobal(1024*144);
        try {uint count=dispatchRead(memory,1024);return Enumerable.Range(0,(int)count).Select(i=>Marshal.PtrToStructure<Dispatch>(IntPtr.Add(memory,i*144))).ToArray();}
        finally {Marshal.FreeHGlobal(memory);}
    }
}
static class Oracle
{
    [MethodImpl(MethodImplOptions.NoInlining)] internal static async Task<IActionResult> AsyncHelper() {
        await Task.Yield();await Task.Yield();return new OkResult();
    }
    internal static TaskCompletionSource<bool> Signal()=>new(TaskCreationOptions.RunContinuationsAsynchronously);
    internal static readonly TaskCompletionSource<bool>[] Started={Signal(),Signal()},Release={Signal(),Signal()};
    internal static readonly Lineage[] Before=new Lineage[2],After=new Lineage[2];internal static int Calls;
    internal static bool CaptureCallsites;
    internal static readonly CallsiteSample?[] BeforeCallsite=new CallsiteSample?[2],AfterCallsite=new CallsiteSample?[2];
    internal static string Mode="";
    internal static readonly TaskCompletionSource<bool>[] ManualStarted={Signal(),Signal()};
    internal static readonly Action?[] ManualContinuations=new Action?[2];
    internal static readonly TaskCompletionSource<bool> DetachedRelease=Signal(),DetachedDone=Signal();
    internal static readonly TaskCompletionSource<bool> ForeignRelease=Signal(),ForeignDone=Signal();
    [MethodImpl(MethodImplOptions.NoInlining)] internal static async Task Foreign() {
        await ForeignRelease.Task;Helper(0,true);ForeignDone.TrySetResult(true);
    }
    [MethodImpl(MethodImplOptions.NoInlining)] internal static void Uncalled() { }
    [MethodImpl(MethodImplOptions.NoInlining)] internal static async Task Detached() {
        await DetachedRelease.Task;Helper(0,true);DetachedDone.TrySetResult(true);
    }
    [MethodImpl(MethodImplOptions.NoInlining)] internal static void Helper(int slot,bool after) {
        var records=Native.Read();uint thread=Native.GetCurrentThreadId();
        var record=records.LastOrDefault(e=>e.Event.Target==3&&e.Event.Phase==1&&e.Event.Thread==thread&&
            !records.Any(stop=>stop.Event.Id==e.Event.Id&&stop.Event.Phase==2));
        if(after) After[slot]=record;else Before[slot]=record;
        if(CaptureCallsites) {var sample=Native.Capture();if(after)AfterCallsite[slot]=sample;else BeforeCallsite[slot]=sample;}
    }
}
readonly struct ManualAwaiter:ICriticalNotifyCompletion
{
    readonly int slot;internal ManualAwaiter(int slot) {this.slot=slot;}
    public ManualAwaiter GetAwaiter()=>this;public bool IsCompleted=>false;public void GetResult() { }
    public void OnCompleted(Action continuation)=>UnsafeOnCompleted(continuation);
    public void UnsafeOnCompleted(Action continuation) {Oracle.ManualContinuations[slot]=continuation;Oracle.ManualStarted[slot].TrySetResult(true);}
}
readonly struct ForgetfulAwaiter:ICriticalNotifyCompletion
{
    public ForgetfulAwaiter GetAwaiter()=>this;public bool IsCompleted=>false;public void GetResult() { }
    public void OnCompleted(Action continuation) { } public void UnsafeOnCompleted(Action continuation) { }
}
[Route("probe")]
public sealed class ProbeController:ControllerBase
{
    [HttpGet("async/{slot:int}")]
    [MethodImpl(MethodImplOptions.NoInlining)] public async Task<IActionResult> Async(int slot) {
        if(Oracle.Mode=="late-box"&&slot==0) _=Oracle.Detached();
        Oracle.Helper(slot,false);Oracle.Started[slot].TrySetResult(true);await Oracle.Release[slot].Task;
        if(Oracle.Mode=="manual-box") await new ManualAwaiter(slot);
        if(Oracle.Mode=="helper")await Oracle.AsyncHelper();
        Oracle.Helper(slot,true);Interlocked.Increment(ref Oracle.Calls);
        if(Oracle.Mode=="exception")throw new InvalidOperationException();
        return Ok();
    }
    [HttpGet("sync/{slot:int}")]
    [MethodImpl(MethodImplOptions.NoInlining)] public IActionResult Sync(int slot) {
        Oracle.Helper(slot,true);Interlocked.Increment(ref Oracle.Calls);return Ok();
    }
}
static class Program
{
    const uint Root=4,Builder=5,Box=6,BoxThread=7;
    static readonly Type BuilderType=typeof(AsyncTaskMethodBuilder<>);
    static readonly Type BoxType=BuilderType.GetNestedTypes(BindingFlags.NonPublic|BindingFlags.Public).Single(t=>t.Name.StartsWith("AsyncStateMachineBox`"));
    static readonly MethodInfo[] Methods={typeof(ProbeController).GetMethod("Async")!,typeof(ProbeController).GetMethod("Sync")!,
        typeof(Oracle).GetMethod("Helper",BindingFlags.NonPublic|BindingFlags.Static)!,
        Assembly.Load("Microsoft.AspNetCore.Hosting").GetType("Microsoft.AspNetCore.Hosting.HostingApplication",true)!.GetMethod("ProcessRequestAsync",BindingFlags.Public|BindingFlags.Instance)!,
        BuilderType.GetMethod("GetStateMachineBox",BindingFlags.NonPublic|BindingFlags.Static)!,
        BoxType.GetMethods(BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.DeclaredOnly).Single(m=>m.Name=="MoveNext"&&m.GetParameters().Length==0),
        BoxType.GetMethods(BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.DeclaredOnly).Single(m=>m.Name=="MoveNext"&&m.GetParameters().Length==1),
        typeof(Native).GetMethod("Capture",BindingFlags.NonPublic|BindingFlags.Static)!};
    static readonly MethodInfo Completion=typeof(Task<IActionResult>).GetMethod("TrySetResult",BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.DeclaredOnly)!;
    static MethodInfo StateBody(MethodInfo method)=>method.GetCustomAttribute<AsyncStateMachineAttribute>()!.StateMachineType
        .GetMethod("MoveNext",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)!;
    static int passed,failed;static readonly List<string> failures=new();
    static void Check(bool condition,string name) {if(condition) passed++;else {failed++;failures.Add(name);}}
    static void Emit(object value)=>Console.WriteLine(JsonSerializer.Serialize(value));
    static string Hash(string path) {using var stream=File.OpenRead(path);return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();}
    static async Task<int> Main(string[] args) {
        try {
            if(args.Length==2&&args[0]=="--client") {using var client=new HttpClient();using var response=await client.GetAsync(args[1]);return response.IsSuccessStatusCode?0:1;}
            if(args.Length==3&&args[0]=="--fixture") return await Fixture(args[1],args[2]);
            if(args.Length==1) return await Parent(Path.GetFullPath(args[0]));
            Emit(new {state="NOT_RUN",code="ASYNC_NATIVE_PROFILER_REQUIRED"});return 3;
        } catch(Exception ex) {Emit(new {state="FAIL",code="ASYNC_LINEAGE_FIXTURE_FAILED",error=ex.GetType().Name,detail=ex.Message,passed,failed,failures,nativeFault=Native.Fault,asyncFault=Native.AsyncFault,confirmedClaims=0,wrongConfirmed=0});return 1;}
    }
    static async Task<int> Parent(string profiler) {
        string self=typeof(Program).Assembly.Location,dotnet=Environment.GetEnvironmentVariable("DOTNET_HOST_PATH")??"dotnet";
        using var nativePin=new FileStream(profiler,FileMode.Open,FileAccess.Read,FileShare.Read);
        using var fixturePin=new FileStream(self,FileMode.Open,FileAccess.Read,FileShare.Read);
        using var runtimePin=new FileStream(BuilderType.Assembly.Location,FileMode.Open,FileAccess.Read,FileShare.Read);
        using var frameworkPin=new FileStream(Methods[3].Module.Assembly.Location,FileMode.Open,FileAccess.Read,FileShare.Read);
        string nativeHash=Hash(profiler),fixtureHash=Hash(self),runtimeHash=Hash(BuilderType.Assembly.Location),frameworkHash=Hash(Methods[3].Module.Assembly.Location);
        var rows=new List<object>();
        foreach(string mode in new[]{"clean","middleware-await","suppressed-flow","foreign-box","unknown-box","manual-box","late-box","box-capacity","gc",
            "gc-relocate","gc-repeat","gc-collected-box","gc-partial","disabled",
            "malformed","config-zero","config-duplicate","config-root","config-no-owner","config-mixed","config-gc","fresh-clean",
            "combined-clean","combined-middleware-await","combined-manual-box","config-combined-value","config-combined-no-callsite",
            "config-combined-no-async","config-combined-nonexact","config-combined-only",
            "task-clean","task-foreign-box","task-manual-box","task-exception","task-helper","task-gc-relocate","task-gc-generational",
            "config-task-root","config-task-duplicate","config-task-range","config-task-empty","config-task-no-async"}) {
            var start=new ProcessStartInfo(dotnet) {UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
            start.ArgumentList.Add(self);start.ArgumentList.Add("--fixture");start.ArgumentList.Add(mode);start.ArgumentList.Add(profiler);
            foreach(string key in new[]{"DOTNET_STARTUP_HOOKS","COR_ENABLE_PROFILING","CORECLR_PROFILER_PATH","TRACE_RW_SPIKE_CALLSITE","TRACE_RW_SPIKE_CALLSITE_EXACT","TRACE_RW_SPIKE_CALLSITE_ONLY","TRACE_RW_SPIKE_ASYNC_CALLSITE","TRACE_RW_SPIKE_REQUEST_TARGET","TRACE_RW_SPIKE_ASYNC_TARGETS","TRACE_RW_SPIKE_ASYNC_GC","TRACE_RW_SPIKE_ASYNC_TASK_TARGETS"}) start.Environment.Remove(key);
            start.Environment["CORECLR_ENABLE_PROFILING"]="1";start.Environment["CORECLR_PROFILER"]="{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
            start.Environment["CORECLR_PROFILER_PATH_64"]=profiler;start.Environment["COMPlus_ReadyToRun"]="0";start.Environment["COMPlus_TieredCompilation"]="0";
            var selected=Methods.ToArray();
            if(mode.StartsWith("task-",StringComparison.Ordinal)||mode.StartsWith("config-task-",StringComparison.Ordinal)) {
                selected=selected.Concat(new[]{Completion,StateBody(Methods[0]),
                    typeof(Oracle).GetMethod("AsyncHelper",BindingFlags.Static|BindingFlags.NonPublic)!,
                    StateBody(typeof(Oracle).GetMethod("AsyncHelper",BindingFlags.Static|BindingFlags.NonPublic)!)}).ToArray();
                start.Environment["TRACE_RW_SPIKE_ASYNC_TASK_TARGETS"]=mode switch {
                    "config-task-root"=>"4,1","config-task-duplicate"=>"9,1,1",
                    "config-task-range"=>"9,33","config-task-empty"=>"9,",_=>"9,1"};
                start.Environment["TRACE_RW_SPIKE_CALLSITE"]="1";
                start.Environment["TRACE_RW_SPIKE_CALLSITE_EXACT"]="1";
                start.Environment["TRACE_RW_SPIKE_ASYNC_CALLSITE"]="1";
            }
            if(mode=="unknown-box") selected[4]=typeof(Oracle).GetMethod("Uncalled",BindingFlags.Static|BindingFlags.NonPublic)!;
            start.Environment["DOTNET_MODIFIABLE_ASSEMBLIES"]="";start.Environment["TRACE_RW_SPIKE_TARGETS"]=string.Join(",",
                (mode=="disabled"?selected.Take(4):selected).Select(m=>m.Module.ModuleVersionId+":"+m.MetadataToken.ToString("x8")));
            if(mode!="config-no-owner") start.Environment["TRACE_RW_SPIKE_REQUEST_TARGET"]="4";
            if(mode=="config-mixed") start.Environment["TRACE_RW_SPIKE_CALLSITE"]="1";
            if(mode is "gc-relocate" or "gc-repeat" or "gc-collected-box" or "gc-partial") start.Environment["TRACE_RW_SPIKE_ASYNC_GC"]="full";
            if(mode=="task-gc-relocate"||mode=="task-gc-generational")start.Environment["TRACE_RW_SPIKE_ASYNC_GC"]="full";
            if(mode=="config-gc") start.Environment["TRACE_RW_SPIKE_ASYNC_GC"]="fullx";
            if(mode!="disabled") start.Environment["TRACE_RW_SPIKE_ASYNC_TARGETS"]=mode switch {
                "malformed"=>"5,6,7junk","config-zero"=>"0,6,7","config-duplicate"=>"5,6,6","config-root"=>"4,6,7",_=>"5,6,7"};
            if(mode=="config-task-no-async")start.Environment.Remove("TRACE_RW_SPIKE_ASYNC_TARGETS");
            if(mode.StartsWith("combined-",StringComparison.Ordinal)||mode.StartsWith("config-combined-",StringComparison.Ordinal)) {
                start.Environment["TRACE_RW_SPIKE_CALLSITE"]="1";start.Environment["TRACE_RW_SPIKE_CALLSITE_EXACT"]="1";
                start.Environment["TRACE_RW_SPIKE_ASYNC_CALLSITE"]="1";
                if(mode=="config-combined-value")start.Environment["TRACE_RW_SPIKE_ASYNC_CALLSITE"]="1junk";
                if(mode=="config-combined-no-callsite") {
                    start.Environment.Remove("TRACE_RW_SPIKE_CALLSITE");start.Environment.Remove("TRACE_RW_SPIKE_CALLSITE_EXACT");
                }
                if(mode=="config-combined-no-async")start.Environment.Remove("TRACE_RW_SPIKE_ASYNC_TARGETS");
                if(mode=="config-combined-nonexact")start.Environment.Remove("TRACE_RW_SPIKE_CALLSITE_EXACT");
                if(mode=="config-combined-only")start.Environment["TRACE_RW_SPIKE_CALLSITE_ONLY"]="1";
            }
            using var child=Process.Start(start)!;var output=child.StandardOutput.ReadToEndAsync();var error=child.StandardError.ReadToEndAsync();
            using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(90));
            try {await child.WaitForExitAsync(timeout.Token);} catch {if(!child.HasExited) child.Kill(true);await child.WaitForExitAsync();await Task.WhenAll(output,error);throw;}
            string result=await output;await error;
            File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("TRACE_ASYNC_DIAGNOSTICS_DIR")??Path.GetDirectoryName(profiler)!,"profile-"+mode+".json"),result);
            if(string.IsNullOrWhiteSpace(result))throw new InvalidOperationException("ASYNC_PROFILE_"+mode+"_EXIT_"+child.ExitCode);
            using var json=JsonDocument.Parse(result);var root=json.RootElement;
            int cp=root.GetProperty("passed").GetInt32(),cf=root.GetProperty("failed").GetInt32();
            Check(child.ExitCode==0&&root.GetProperty("state").GetString()=="PASS","profile_"+mode);passed+=cp;failed+=cf;
            if(root.TryGetProperty("failures",out var names)) foreach(var name in names.EnumerateArray()) failures.Add(mode+":"+name.GetString());
            rows.Add(new {profile=mode,exit=child.ExitCode,passed=cp,failed=cf,
                nativeFault=root.TryGetProperty("nativeFault",out var nf)?nf.GetUInt32():0,
                asyncFault=root.TryGetProperty("asyncFault",out var af)?af.GetUInt32():0,
                gcCount=root.TryGetProperty("gcCount",out var gc)?gc.GetUInt32():0,
                gcMoves=root.TryGetProperty("gcMoves",out var gm)?gm.GetUInt32():0,
                gcRetired=root.TryGetProperty("gcRetired",out var gr)?gr.GetUInt32():0,
                dispatch=root.TryGetProperty("dispatch",out var ds)?ds.Clone():default});
        }
        Check(nativeHash==Hash(profiler)&&fixtureHash==Hash(self)&&runtimeHash==Hash(BuilderType.Assembly.Location)&&frameworkHash==Hash(Methods[3].Module.Assembly.Location),"artifact_pins_intact");
        Emit(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,profiles=rows,nativeSha256=nativeHash,fixtureSha256=fixtureHash,
            runtimeSha256=runtimeHash,frameworkSha256=frameworkHash,runtimeMvid=BuilderType.Module.ModuleVersionId,
            builderToken=Methods[4].MetadataToken,boxTokens=new[]{Methods[5].MetadataToken,Methods[6].MetadataToken},
            scope="NATIVE_ASYNC_BOX_CANDIDATE",requestOwnership="NOT_PROVEN",asyncOwnership="NOT_PROVEN",dispatchAuthority="NOT_PROVEN",productCapability="DISABLED",confirmedClaims=0,wrongConfirmed=0});return failed==0?0:1;
    }
    static async Task Await(Task task) {if(await Task.WhenAny(task,Task.Delay(10000))!=task) throw new TimeoutException();await task;}
    [MethodImpl(MethodImplOptions.NoInlining)] static async Task Forgotten() {await new ForgetfulAwaiter();}
    [MethodImpl(MethodImplOptions.NoInlining)] static WeakReference EphemeralBox()=>new(Forgotten());
    static async Task<IHost> Host(string mode) {
        var host=Microsoft.Extensions.Hosting.Host.CreateDefaultBuilder().ConfigureLogging(l=>l.ClearProviders()).ConfigureWebHostDefaults(web=> {
            web.UseKestrel().UseUrls("http://127.0.0.1:0");web.ConfigureServices(s=>s.AddControllers());
            web.Configure(app=> {app.Use(async (context,next)=> {
                if(mode=="middleware-await") {int slot=context.Request.Path.Value!.EndsWith("/0")?0:1;Oracle.Started[slot].TrySetResult(true);await Oracle.Release[slot].Task;}
                await next();});app.UseRouting();app.UseEndpoints(e=>e.MapControllers());});
        }).Build();await host.StartAsync();return host;
    }
    static async Task<int> Fixture(string mode,string profiler) {
        bool taskProfile=mode.StartsWith("task-",StringComparison.Ordinal);
        if(taskProfile)mode=mode[5..];
        Native.Load(profiler);bool combined=mode.StartsWith("combined-",StringComparison.Ordinal);
        if(combined)mode=mode[9..];Oracle.Mode=mode;Oracle.CaptureCallsites=combined;
        Check(Marshal.SizeOf<Invocation>()==40&&Marshal.SizeOf<Lineage>()==64&&Marshal.SizeOf<CallsiteFrame>()==32,"opaque_identity_only_abi");
        if(mode=="malformed"||mode.StartsWith("config-")) {Check(Native.State==2&&Native.Fault==1,"malformed_native_config_rejected");Check(Native.Read().Length==0,"malformed_no_lineage");return Finish();}
        Check(Native.State==1&&Native.Fault==0,"native_initialized");using var host=await Host(mode);
        bool noGc=GC.TryStartNoGCRegion(64*1024*1024);Check(noGc,"bounded_no_gc_fixture_region");
        try {
            string address=host.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
            using var client=new HttpClient {BaseAddress=new Uri(address),Timeout=TimeSpan.FromSeconds(15)};
            string endpoint=mode=="middleware-await"?"sync/":"async/";
            var first=client.GetAsync("/probe/"+endpoint+"0");await Await(Oracle.Started[0].Task);
            var second=client.GetAsync("/probe/"+endpoint+"1");await Await(Oracle.Started[1].Task);
            if(mode!="disabled") for(int i=0;i<200;i++) {if(Native.Read().Count(e=>e.Event.Target==Root&&e.Event.Phase==2)==2) break;await Task.Delay(10);}
            Check(!first.IsCompleted&&!second.IsCompleted,"two_actual_http_requests_suspended");var suspended=Native.Read();
            if(taskProfile) {
                var kickoffs=suspended.Where(e=>e.Event.Target==1&&e.Event.Phase==2).ToArray();
                Check(kickoffs.Length==2&&kickoffs.All(e=>e.Box!=0&&e.Owner!=0)&&kickoffs.Select(e=>e.Box).Distinct().Count()==2,
                    "actual_kickoff_return_tasks_have_distinct_box_identities");
                Check(kickoffs.All(k=>!suspended.Any(e=>e.Event.Target==9&&e.Event.Phase==2&&e.Event.Outcome==0&&e.Box==k.Box)),
                    "suspended_action_tasks_have_no_completion_record");
            }
            if(mode=="disabled") Check(Native.AsyncState==0&&suspended.Length==0,"default_async_lane_disabled");
            else {
                Check(Native.AsyncState==1&&Native.AsyncFault==0,"native_async_lane_open");var roots=suspended.Where(e=>e.Event.Target==Root&&e.Event.Phase==1).ToArray();
                Check(roots.Length==2&&roots.Select(e=>e.Owner).Distinct().Count()==2,"two_exact_native_roots");
                foreach(var root in roots) Check(suspended.Any(e=>e.Event.Target==Builder&&e.Event.Phase==2&&e.Owner==root.Owner&&e.Box!=0)==(mode!="unknown-box"),"actual_builder_return_box_for_root");
                Check(Native.Read(1).Length==0,"undersized_read_no_partial_lineage");
            }
            if(mode=="suppressed-flow") {Task orphan;using(ExecutionContext.SuppressFlow()) orphan=Task.Run(()=>Oracle.Helper(0,true));await orphan;Check(Oracle.After[0].Owner==0&&Oracle.After[0].Box==0,"suppressed_foreign_task_cannot_borrow_owner");}
            if(mode=="foreign-box") {
                var foreign=Oracle.Foreign();Oracle.ForeignRelease.TrySetResult(true);await Await(Oracle.ForeignDone.Task);await foreign;
                Check(Oracle.After[0].Owner==0&&Oracle.After[0].Box!=0,"actual_foreign_box_cannot_borrow_outstanding_request_owner");
                if(taskProfile) {
                    var foreignTask=new TaskCompletionSource<IActionResult>();
                    Check(foreignTask.TrySetResult(new OkResult())&&!foreignTask.TrySetResult(new OkResult()),
                        "independent_foreign_task_completion_and_failed_repeat");
                    Check(Native.Read().Any(e=>e.Event.Target==9&&e.Event.Phase==2&&e.Event.Outcome==1&&e.Box==0&&e.Owner==0),
                        "failed_foreign_completion_attempt_has_no_owned_task_identity");
                }
            }
            Task[]? retained=null;
            if(mode=="box-capacity") {
                retained=Enumerable.Range(0,1025).Select(_=>Oracle.Foreign()).ToArray();
                Check(Native.AsyncState==1&&Native.AsyncFault==0,"box_capacity_drops_only_new_box");
                Check(Native.Read().Where(e=>e.Event.Target==Root&&e.Event.Phase==1).All(r=>
                    Native.Read().Any(e=>e.Event.Target==1&&e.Event.Phase==2&&e.Owner==r.Owner&&e.Box!=0)) || !taskProfile,
                    "capacity_preserves_existing_request_task_identity");
                Check(Native.State==1&&Native.Fault==0,"box_capacity_preserves_legacy_invocation_channel");
            }
            if(mode=="gc") {GC.Collect(mode=="gc-partial"||mode=="gc-generational"?0:2,GCCollectionMode.Forced,true,true);Check(Native.AsyncState==2&&Native.AsyncFault==7&&Native.Read().Length==0,"gc_invalidates_all_borrowed_object_identities");Check(Native.State==1&&Native.Fault==0,"gc_preserves_legacy_invocation_channel");}
            if(mode=="gc-relocate"||mode=="gc-repeat"||mode=="gc-collected-box"||mode=="gc-partial"||mode=="gc-generational") {
                WeakReference? weak=null;ulong deadId=0;
                if(mode=="gc-collected-box") {weak=EphemeralBox();deadId=Native.Read().Last(e=>e.Event.Target==Builder&&e.Event.Phase==2).Box;Check(weak.IsAlive&&deadId!=0,"ephemeral_actual_async_box_created");}
                uint beforeCount=Native.GcCount,beforeMoves=Native.GcMoves,beforeRetired=Native.GcRetired;
                GC.Collect(2,GCCollectionMode.Forced,true,true);
                Check(Native.AsyncState==1&&Native.AsyncFault==0,"full_gc_actual_range_map_preserves_identity_lane");
                Check(Native.GcCount==beforeCount+1&&Native.GcMoves>beforeMoves,"actual_compacting_gc_moves_tracked_boxes");
                if(mode=="gc-repeat") {
                    GC.Collect(2,GCCollectionMode.Forced,true,false);
                    Check(Native.AsyncState==1&&Native.AsyncFault==0&&Native.GcCount==beforeCount+2,"second_actual_full_gc_preserves_same_box_instances");
                }
                if(weak!=null) {
                    Check(!weak.IsAlive&&Native.GcRetired>beforeRetired,"independent_weak_reference_confirms_collected_box");
                    var dead=Native.Read().Where(e=>e.Box==deadId).ToArray();Check(dead.Length>0&&dead.All(e=>e.Owner==0&&e.Relation==4),"collected_box_old_identity_tombstone");
                    var fresh=EphemeralBox();ulong freshId=Native.Read().Last(e=>e.Event.Target==Builder&&e.Event.Phase==2).Box;
                    Check(fresh.IsAlive&&freshId!=0&&freshId!=deadId,"new_actual_box_never_reuses_retired_opaque_identity");
                    Check(Native.Read().Where(e=>e.Box==deadId).All(e=>e.Relation==4),"retired_box_records_never_revive_after_new_allocation");
                }
            }
            Oracle.Release[1].TrySetResult(true);
            if(mode=="manual-box") {await Await(Oracle.ManualStarted[1].Task);Check(!second.IsCompleted,"custom_awaiter_has_no_runtime_dispatch");Oracle.ManualContinuations[1]!();}
            using(var response=await second) Check((int)response.StatusCode==(mode=="exception"?500:200),"second_actual_http_completed_first");Check(!first.IsCompleted,"first_actual_http_remains_pending");
            Oracle.Release[0].TrySetResult(true);
            if(mode=="manual-box") {await Await(Oracle.ManualStarted[0].Task);Oracle.ManualContinuations[0]!();}
            using(var response=await first) Check((int)response.StatusCode==(mode=="exception"?500:200),"first_actual_http_completed_last");Check(Oracle.Calls==2,"independent_actual_controller_body_count");
            if(mode!="disabled"&&mode!="gc"&&mode!="gc-partial-unused") {
                var records=Native.Read();var roots=records.Where(e=>e.Event.Target==Root&&e.Event.Phase==1).ToArray();
                if(taskProfile) {
                    var kickoffs=records.Where(e=>e.Event.Target==1&&e.Event.Phase==2).ToArray();
                    foreach(var kickoff in kickoffs) {
                        var completions=records.Where(e=>e.Event.Target==9&&e.Event.Phase==2&&e.Event.Outcome==0&&e.Box==kickoff.Box).ToArray();
                        if(mode=="exception") {
                            Check(completions.Length==0,"faulted_action_task_has_no_successful_completion_record");continue;
                        }
                Check(completions.Length==1&&completions[0].Owner==kickoff.Owner&&completions[0].Event.Sequence>kickoff.Event.Sequence,
                            "same_returned_task_completes_once_under_same_candidate_root");
                        Check(records.Any(e=>e.Event.Target==9&&e.Event.Phase==1&&e.Event.Id==completions.SingleOrDefault().Event.Id&&
                            e.Box==kickoff.Box&&e.Owner==kickoff.Owner),"task_completion_actual_native_start_stop_pair");
                        var completionStart=records.SingleOrDefault(e=>e.Event.Target==9&&e.Event.Phase==1&&e.Event.Id==completions.SingleOrDefault().Event.Id);
                        var bodies=records.Where(e=>e.Event.Target==10&&e.Event.Id==completionStart.Event.Parent).ToArray();
                        Check(bodies.Length==2&&bodies.All(e=>e.Owner==kickoff.Owner&&e.Box==kickoff.Box)&&
                            bodies.Count(e=>e.Event.Phase==1)==1&&bodies.Count(e=>e.Event.Phase==2&&e.Event.Outcome==0)==1,
                            "successful_task_completion_belongs_to_exact_compiled_action_move_next");
                        var kickoffStart=records.Single(e=>e.Event.Target==1&&e.Event.Phase==1&&e.Event.Id==kickoff.Event.Id);
                        Check(records.Any(e=>e.Event.Target==10&&e.Event.Phase==1&&e.Event.Parent==kickoff.Event.Id&&
                            e.Owner==kickoff.Owner&&e.Box==kickoffStart.Box),"first_compiled_move_next_belongs_to_exact_kickoff");
                    }
                    if(mode=="foreign-box")Check(records.Any(e=>e.Event.Target==9&&e.Event.Phase==2&&e.Box!=0&&e.Owner==0)&&
                        records.Where(e=>e.Event.Target==9&&e.Owner==0).All(e=>kickoffs.All(k=>k.Box!=e.Box)),
                        "foreign_task_completion_cannot_borrow_owned_return_task");
                    if(mode=="helper")Check(records.Any(e=>e.Event.Target==12&&e.Event.Phase==1&&e.Box!=0&&
                        kickoffs.All(k=>k.Box!=e.Box)),"nested_async_helper_uses_distinct_task_and_body_identity");
                }
                for(int slot=0;slot<2;slot++) {
                    if(mode=="unknown-box") Check(Oracle.After[slot].Owner==0&&Oracle.After[slot].Box==0,"unknown_box_no_owner_recovery_"+slot);
                    else {Check(Oracle.After[slot].Owner==roots[slot].Owner&&Oracle.After[slot].Box!=0,"postawait_exact_box_owner_"+slot);Check(records.Any(e=>(e.Event.Target==Box||e.Event.Target==BoxThread)&&e.Event.Phase==1&&e.Box==Oracle.After[slot].Box&&e.Owner==roots[slot].Owner),"actual_box_receiver_join_"+slot);}
                }
                if(mode!="unknown-box") Check(Oracle.After[0].Box!=Oracle.After[1].Box,"two_sibling_box_instances_never_merge");
                Check(records.All(e=>e.Relation is 1 or 3 or 4&&e.Epoch>0),"identity_enum_epoch_allowlist");
                Check(records.Select(e=>e.Event.Sequence).SequenceEqual(Enumerable.Range(1,records.Length).Select(i=>(ulong)i)),"shared_native_sequence");Oracle.Helper(0,true);Check(Oracle.After[0].Owner==0,"direct_helper_does_not_resurrect_completed_owner");
                if(mode=="late-box") {
                    Oracle.DetachedRelease.TrySetResult(true);await Await(Oracle.DetachedDone.Task);
                    Check(first.IsCompleted&&second.IsCompleted&&Oracle.After[0].Owner==roots[0].Owner&&Oracle.After[0].Box!=0,
                        "actual_detached_box_after_request_teardown_remains_only_candidate");
                }
                if(mode=="manual-box") Check(Oracle.ManualContinuations.All(c=>c!=null),"same_actual_box_identity_cannot_certify_dispatch_authority");
            }
            if(mode=="gc") Check(Native.Read().Length==0&&Native.AsyncState==2,"gc_lane_never_revives_after_continuations");
            if(mode=="box-capacity") {Check(Native.AsyncState==1&&Native.AsyncFault==0,"capacity_does_not_permanently_fault_profiler");GC.KeepAlive(retained);}
            if(combined) {
                if(mode=="middleware-await")Check(Oracle.BeforeCallsite.All(s=>s==null),"sync_controller_has_no_preawait_helper_capture");
                foreach(int slot in new[]{0,1})foreach(var sample in mode=="middleware-await"?
                    new[]{Oracle.AfterCallsite[slot]}:new[]{Oracle.BeforeCallsite[slot],Oracle.AfterCallsite[slot]}) {
                    Check(sample is {Code:0,Count:2},"combined_exact_two_frame_capture_"+slot);
                    if(sample is {Code:0,Count:2}) {
                        Check(sample.Frames[0].Mvid==Methods[7].Module.ModuleVersionId&&sample.Frames[0].Token==Methods[7].MetadataToken&&
                            sample.Frames[1].Mvid==Methods[2].Module.ModuleVersionId&&sample.Frames[1].Token==Methods[2].MetadataToken&&
                            sample.Frames.All(f=>f.Flags==1&&f.Reserved==0),"combined_exact_capture_and_helper_identity_"+slot);
                    }
                }
            }
            if(mode=="gc-generational") {
                var taskIds=new HashSet<ulong>(Native.Read().Where(e=>e.Event.Target==1&&e.Event.Phase==2).Select(e=>e.Box));
                for(int i=0;i<44;i++) {
                    Oracle.Started[0]=Oracle.Signal();Oracle.Release[0]=Oracle.Signal();
                    var childStart=new ProcessStartInfo(Environment.GetEnvironmentVariable("DOTNET_HOST_PATH")??"dotnet") {UseShellExecute=false,CreateNoWindow=true};
                    foreach(string key in childStart.Environment.Keys.ToArray())if(key.StartsWith("TRACE_RW_")||key.StartsWith("CORECLR_")||key=="DOTNET_STARTUP_HOOKS")childStart.Environment.Remove(key);
                    foreach(string arg in new[]{typeof(Program).Assembly.Location,"--client",address+"/probe/async/0"})childStart.ArgumentList.Add(arg);
                    using var child=Process.Start(childStart)!;
                    try {
                    if(!Oracle.Started[0].Task.Wait(15000))throw new TimeoutException();
                    Thread.Sleep(10); // kickoff has returned its actual suspended Task.
                    var kickoff=Native.Read().Last(e=>e.Event.Target==1&&e.Event.Phase==2);
                    GC.Collect(i%2,GCCollectionMode.Forced,true,true);
                    Oracle.Release[0].TrySetResult(true);if(!child.WaitForExit(15000))throw new TimeoutException();
                    var events=Native.Read();
                    Check(child.ExitCode==0&&Native.AsyncState==1&&Native.AsyncFault==0&&Native.State==1&&Native.Fault==0,
                        "sequential_request_gen0_gen1_profiler_live_"+i);
                    Check(kickoff.Box!=0&&taskIds.Add(kickoff.Box)&&events.Any(e=>e.Event.Target==9&&e.Event.Phase==2&&
                        e.Event.Outcome==0&&e.Box==kickoff.Box&&e.Owner==kickoff.Owner&&e.Relation==1),
                        "sequential_request_unique_task_success_after_gc_"+i);
                    } finally {if(!child.HasExited) {child.Kill(true);child.WaitForExit();}}
                }
                Check(Native.GcCount>=45,"forty_plus_actual_requests_with_ephemeral_gc");
            }
            Check(Native.State==1&&Native.Fault==0,"native_body_and_legacy_channel_preserved");
        } finally {if(noGc&&System.Runtime.GCSettings.LatencyMode==System.Runtime.GCLatencyMode.NoGCRegion) GC.EndNoGCRegion();}
        await host.StopAsync();return Finish();
    }
    static int Finish() {Emit(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,nativeFault=Native.Fault,asyncFault=Native.AsyncFault,
        lineage=failed==0?null:Native.Read().Where(e=>e.Event.Target is 1 or 3 or 4 or 9 or 10).Select(e=>new {e.Event.Sequence,e.Event.Id,e.Event.Parent,e.Event.Target,e.Event.Phase,e.Event.Outcome,e.Owner,e.Box,e.Relation,e.Epoch}).ToArray(),
        generationCount=Native.GenerationCount,boundsResult=Native.BoundsResult,boundsCount=Native.BoundsCount,gcCount=Native.GcCount,gcMoves=Native.GcMoves,gcRetired=Native.GcRetired,
        dispatch=Native.Dispatches().Select(d=>new {d.Invocation,d.Code,d.Count,frames=new[]{d.First,d.Second,d.Third,d.Fourth}.Select(f=> {
            var module=AppDomain.CurrentDomain.GetAssemblies().SelectMany(a=>a.GetModules()).SingleOrDefault(m=>m.ModuleVersionId==f.Mvid);
            var method=f.Token==0?null:module?.ResolveMethod((int)f.Token);return new {type=method?.DeclaringType?.FullName,name=method?.Name,flags=f.Flags};
        })}),scope="NATIVE_ASYNC_BOX_CANDIDATE",confirmedClaims=0,wrongConfirmed=0});return failed==0?0:1;}
}
