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
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace RequestOwnershipFixture;

[StructLayout(LayoutKind.Sequential)]
struct Invocation
{
    internal ulong Sequence, Id, Parent;
    internal uint Target, Thread, Phase, Outcome;
}
[StructLayout(LayoutKind.Sequential)]
struct OwnerRecord
{
    internal Invocation Event;
    internal ulong Owner;
    internal uint Relation, Lifetime;
}
static class Native
{
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate uint ReadDelegate(IntPtr pointer,uint capacity);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate uint StateDelegate();
    static ReadDelegate read=null!;
    static StateDelegate state=null!,fault=null!,ownerState=null!,ownerFault=null!;
    internal static void Load(string path)
    {
        IntPtr library=NativeLibrary.Load(path);
        T Bind<T>(string name) where T:Delegate => Marshal.GetDelegateForFunctionPointer<T>(NativeLibrary.GetExport(library,name));
        read=Bind<ReadDelegate>("SpikeOwnerRead");state=Bind<StateDelegate>("SpikeState");fault=Bind<StateDelegate>("SpikeFault");
        ownerState=Bind<StateDelegate>("SpikeOwnerState");ownerFault=Bind<StateDelegate>("SpikeOwnerFault");
    }
    internal static uint State => state();
    internal static uint Fault => fault();
    internal static uint OwnerState => ownerState();
    internal static uint OwnerFault => ownerFault();
    internal static OwnerRecord[] Read(uint capacity=8192)
    {
        IntPtr pointer=Marshal.AllocHGlobal(8192*56);
        try {
            uint count=read(pointer,capacity);
            return Enumerable.Range(0,(int)count).Select(i=>Marshal.PtrToStructure<OwnerRecord>(IntPtr.Add(pointer,i*56))).ToArray();
        } finally { Marshal.FreeHGlobal(pointer); }
    }
}
static class Oracle
{
    internal static readonly TaskCompletionSource<bool>[] Started={Signal(),Signal()};
    internal static readonly TaskCompletionSource<bool>[] Release={Signal(),Signal()};
    internal static readonly HttpContext?[] Accepted=new HttpContext?[2],Executed=new HttpContext?[2];
    internal static readonly OwnerRecord[] Body=new OwnerRecord[2];
    internal static int SyncCalls,AsyncBefore,AsyncAfter,SkippedCalls,ThrowCalls,OrphanCalls,NetworkDeliveries,NestedAttempts;
    internal static bool SpoofContext;
    internal static Func<Task>? Nested;
    internal static Func<string,Task>? DirectFramework;
    internal static TaskCompletionSource<bool> Signal() => new(TaskCreationOptions.RunContinuationsAsynchronously);
    internal static void Observe(ControllerBase controller,int slot,uint target)
    {
        Executed[slot]=controller.HttpContext;
        Body[slot]=Native.Read().LastOrDefault(e=>e.Event.Target==target&&e.Event.Phase==1);
    }
    [MethodImpl(MethodImplOptions.NoInlining)] internal static void Orphan() { Interlocked.Increment(ref OrphanCalls); }
}
sealed class ShortCircuit:IActionFilter
{
    public void OnActionExecuting(ActionExecutingContext context) { context.Result=new StatusCodeResult(409); }
    public void OnActionExecuted(ActionExecutedContext context) { }
}
[Route("probe")]
public sealed class ProbeController:ControllerBase
{
    [HttpGet("sync/{slot:int}")]
    [MethodImpl(MethodImplOptions.NoInlining)] public IActionResult Sync(int slot)
    {
        if(Oracle.SpoofContext) ControllerContext=new ControllerContext {HttpContext=new DefaultHttpContext()};
        Interlocked.Increment(ref Oracle.SyncCalls);Oracle.Observe(this,slot,1);return Ok();
    }
    [HttpGet("async/{slot:int}")]
    [MethodImpl(MethodImplOptions.NoInlining)] public async Task<IActionResult> Async(int slot)
    {
        Interlocked.Increment(ref Oracle.AsyncBefore);Oracle.Observe(this,slot,2);Oracle.Started[slot].TrySetResult(true);
        await Oracle.Release[slot].Task;
        // A continuation may execute the same selected helper without a request
        // ancestor. Method/thread/token equality must not recover an owner.
        Oracle.Orphan();Interlocked.Increment(ref Oracle.AsyncAfter);return Ok();
    }
    [HttpGet("skipped")][ServiceFilter(typeof(ShortCircuit))]
    [MethodImpl(MethodImplOptions.NoInlining)] public IActionResult Skipped() { Oracle.SkippedCalls++;return Ok(); }
    [HttpGet("throws")]
    [MethodImpl(MethodImplOptions.NoInlining)] public IActionResult Throws() { Oracle.ThrowCalls++;throw new InvalidOperationException(); }
}
// Fixture-only wrapper records the real IHttpApplication object supplied by
// Hosting. It forwards all network processing unchanged to the local Kestrel.
// The nested counterexample invokes that SAME framework object without transport.
sealed class CaptureServer:IServer
{
    readonly IServer inner;
    internal CaptureServer(IServer inner) { this.inner=inner; }
    public IFeatureCollection Features => inner.Features;
    public Task StartAsync<TContext>(IHttpApplication<TContext> application,CancellationToken token) where TContext:notnull
    {
        Oracle.DirectFramework=async path => {
            var features=new FeatureCollection();
            features.Set<IHttpRequestFeature>(new HttpRequestFeature { Method="GET",Path=path,Protocol="HTTP/1.1" });
            features.Set<IHttpResponseFeature>(new HttpResponseFeature());
            features.Set<IHttpResponseBodyFeature>(new StreamResponseBodyFeature(Stream.Null));
            TContext context=application.CreateContext(features);
            try { await application.ProcessRequestAsync(context); }
            finally { application.DisposeContext(context,null); }
        };
        Oracle.Nested=() => Oracle.DirectFramework("/nested");
        return inner.StartAsync(new DeliveryOracle<TContext>(application),token);
    }
    public Task StopAsync(CancellationToken token) => inner.StopAsync(token);
    public void Dispose() => inner.Dispose();
}
sealed class DeliveryOracle<TContext>:IHttpApplication<TContext> where TContext:notnull
{
    readonly IHttpApplication<TContext> application;
    internal DeliveryOracle(IHttpApplication<TContext> application) { this.application=application; }
    public TContext CreateContext(IFeatureCollection features) => application.CreateContext(features);
    public Task ProcessRequestAsync(TContext context) {
        Interlocked.Increment(ref Oracle.NetworkDeliveries);return application.ProcessRequestAsync(context);
    }
    public void DisposeContext(TContext context,Exception? exception) => application.DisposeContext(context,exception);
}
static class Program
{
    static readonly MethodInfo FrameworkRoot=Assembly.Load("Microsoft.AspNetCore.Hosting")
        .GetType("Microsoft.AspNetCore.Hosting.HostingApplication",true)!
        .GetMethod("ProcessRequestAsync",BindingFlags.Public|BindingFlags.Instance)!;
    static readonly MethodInfo[] Methods={typeof(ProbeController).GetMethod("Sync")!,typeof(ProbeController).GetMethod("Async")!,
        typeof(ProbeController).GetMethod("Skipped")!,typeof(ProbeController).GetMethod("Throws")!,
        typeof(Oracle).GetMethod("Orphan",BindingFlags.NonPublic|BindingFlags.Static)!,FrameworkRoot};
    const uint RootTarget=6;
    static int passed,failed;
    static readonly List<string> failures=new();
    static void Check(bool condition,string name) { if(condition) passed++;else { failed++;failures.Add(name); } }
    static void Emit(object value) => Console.WriteLine(JsonSerializer.Serialize(value));
    static string Hash(string path) { using var file=File.OpenRead(path);return Convert.ToHexString(SHA256.HashData(file)).ToLowerInvariant(); }
    static async Task<int> Main(string[] args)
    {
        try {
            if(args.Length==3&&args[0]=="--fixture") return await Fixture(args[1],args[2]);
            if(args.Length==1) return await Parent(Path.GetFullPath(args[0]));
            Emit(new { state="NOT_RUN",code="REQUEST_OWNER_PROFILER_REQUIRED" });return 3;
        } catch {
            Emit(new {state="FAIL",code="REQUEST_OWNER_FIXTURE_FAILED",passed,failed,failures,confirmedClaims=0,wrongConfirmed=0});return 1;
        }
    }
    static async Task<int> Parent(string profiler)
    {
        string self=typeof(Program).Assembly.Location;
        using var nativePin=new FileStream(profiler,FileMode.Open,FileAccess.Read,FileShare.Read);
        using var fixturePin=new FileStream(self,FileMode.Open,FileAccess.Read,FileShare.Read);
        using var frameworkPin=new FileStream(FrameworkRoot.Module.Assembly.Location,FileMode.Open,FileAccess.Read,FileShare.Read);
        string exact=string.Join(",",Methods.Select(m=>m.Module.ModuleVersionId.ToString("D")+":"+m.MetadataToken.ToString("x8")));
        string nativeHash=Hash(profiler),fixtureHash=Hash(self),frameworkHash=Hash(FrameworkRoot.Module.Assembly.Location);
        string dotnet=Environment.GetEnvironmentVariable("DOTNET_HOST_PATH")??"dotnet";
        var rows=new List<object>();
        foreach(string mode in new[]{"clean","wrong-owner","disabled","malformed","middleware-await","action-await","nested","context-spoof","framework-direct","capacity","fresh-clean"}) {
            var start=new ProcessStartInfo(dotnet) {UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
            start.ArgumentList.Add(self);start.ArgumentList.Add("--fixture");start.ArgumentList.Add(mode);start.ArgumentList.Add(profiler);
            foreach(string key in new[]{"DOTNET_STARTUP_HOOKS","COR_ENABLE_PROFILING","CORECLR_PROFILER_PATH","TRACE_RW_SPIKE_CALLSITE","TRACE_RW_SPIKE_REQUEST_TARGET"}) start.Environment.Remove(key);
            start.Environment["CORECLR_ENABLE_PROFILING"]="1";start.Environment["CORECLR_PROFILER"]="{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
            start.Environment["CORECLR_PROFILER_PATH_64"]=profiler;
            start.Environment["COMPlus_ReadyToRun"]="0";start.Environment["COMPlus_TieredCompilation"]="0";
            start.Environment["DOTNET_MODIFIABLE_ASSEMBLIES"]="";
            start.Environment["TRACE_RW_SPIKE_TARGETS"]=exact;
            if(mode!="disabled") start.Environment["TRACE_RW_SPIKE_REQUEST_TARGET"]=mode=="wrong-owner"?"3":mode=="malformed"?"6junk":"6";
            using var child=Process.Start(start)!;
            var output=child.StandardOutput.ReadToEndAsync();var error=child.StandardError.ReadToEndAsync();
            using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(90));
            try { await child.WaitForExitAsync(timeout.Token); }
            catch { if(!child.HasExited) child.Kill(true);await child.WaitForExitAsync();await Task.WhenAll(output,error);throw; }
            string result=await output;await error; // Runtime stderr is discarded, never saved.
            using var json=JsonDocument.Parse(result);var root=json.RootElement;
            int cp=root.GetProperty("passed").GetInt32(),cf=root.GetProperty("failed").GetInt32();
            bool ok=child.ExitCode==0&&root.GetProperty("state").GetString()=="PASS";
            Check(ok,"profile_"+mode);passed+=cp;failed+=cf;
            if(!ok&&root.TryGetProperty("failures",out var errors)) foreach(var item in errors.EnumerateArray()) failures.Add(mode+":"+item.GetString());
            rows.Add(new {profile=mode,exit=child.ExitCode,passed=cp,failed=cf});
        }
        Check(nativeHash==Hash(profiler)&&fixtureHash==Hash(self)&&frameworkHash==Hash(FrameworkRoot.Module.Assembly.Location),"owned_artifact_pins_intact");
        Emit(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,profiles=rows,nativeSha256=nativeHash,fixtureSha256=fixtureHash,
            frameworkSha256=frameworkHash,frameworkMvid=FrameworkRoot.Module.ModuleVersionId,frameworkToken=FrameworkRoot.MetadataToken,
            scope="NATIVE_REQUEST_CALL_WINDOW",requestOwnership="NOT_PROVEN",asyncOwnership="NOT_PROVEN",serverParser="NOT_PROVEN",
            productCapability="DISABLED",confirmedClaims=0,wrongConfirmed=0});
        return failed==0?0:1;
    }
    static async Task<IHost> Host(string mode)
    {
        var host=Microsoft.Extensions.Hosting.Host.CreateDefaultBuilder().ConfigureLogging(l=>l.ClearProviders()).ConfigureWebHostDefaults(web=> {
            web.UseKestrel().UseUrls("http://127.0.0.1:0");
            web.ConfigureServices(services=> {
                services.AddControllers();services.AddSingleton<ShortCircuit>();
                var descriptor=services.Last(d=>d.ServiceType==typeof(IServer));services.Remove(descriptor);
                services.AddSingleton<IServer>(provider=>new CaptureServer(descriptor.ImplementationInstance as IServer??
                    descriptor.ImplementationFactory?.Invoke(provider) as IServer??
                    (IServer)ActivatorUtilities.CreateInstance(provider,descriptor.ImplementationType!)));
            });
            web.Configure(app=> {
                app.Use(async (context,next)=> {
                    if(context.Request.Path=="/nested") { context.Response.StatusCode=204;return; }
                    if(context.Request.Path.Value!.EndsWith("/0")||context.Request.Path.Value.EndsWith("/1")) {
                        int slot=context.Request.Path.Value.EndsWith("/0")?0:1;Oracle.Accepted[slot]=context;
                        if(mode=="middleware-await") { Oracle.Started[slot].TrySetResult(true);await Oracle.Release[slot].Task; }
                    }
                    if(mode=="nested"&&Interlocked.Increment(ref Oracle.NestedAttempts)==1) await Oracle.Nested!();
                    await next();
                });
                app.UseRouting();app.UseEndpoints(endpoints=>endpoints.MapControllers());
            });
        }).Build();
        await host.StartAsync();return host;
    }
    static async Task Await(Task task)
    {
        if(await Task.WhenAny(task,Task.Delay(10000))!=task) throw new TimeoutException();await task;
    }
    static async Task RootsClosed(int count)
    {
        for(int i=0;i<100;i++) {
            if(Native.Read().Count(e=>e.Event.Target==RootTarget&&e.Event.Phase==2)>=count) return;
            await Task.Delay(10);
        }
        throw new TimeoutException();
    }
    static async Task<int> Fixture(string mode,string profiler)
    {
        Native.Load(profiler);
        Oracle.SpoofContext=mode=="context-spoof";
        Check(Marshal.SizeOf<Invocation>()==40&&Marshal.SizeOf<OwnerRecord>()==56,"identity_only_abi");
        if(mode=="malformed") {
            Check(Native.State==2&&Native.Fault==1,"malformed_owner_target_native_config_rejected");
            Check(Native.Read().Length==0,"malformed_owner_target_no_records");return Finish();
        }
        Check(Native.State==1&&Native.Fault==0,"native_initialized");
        Check(Native.OwnerState==(mode=="disabled"?0u:1u),"owner_opt_in_state");
        Oracle.Orphan();
        using var host=await Host(mode);
        string address=host.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        using var client=new HttpClient {BaseAddress=new Uri(address),Timeout=TimeSpan.FromSeconds(15)};
        if(mode=="middleware-await"||mode=="action-await") {
            string endpoint=mode=="middleware-await"?"sync/":"async/";
            Task<HttpResponseMessage> first=client.GetAsync("/probe/"+endpoint+"0");await Await(Oracle.Started[0].Task);await RootsClosed(1);
            Task<HttpResponseMessage> second=client.GetAsync("/probe/"+endpoint+"1");await Await(Oracle.Started[1].Task);await RootsClosed(2);
            Check(!first.IsCompleted&&!second.IsCompleted,"native_request_kickoffs_closed_while_two_http_requests_outstanding");
            var suspended=Native.Read();var roots=suspended.Where(e=>e.Relation==1&&e.Event.Phase==1).ToArray();
            Check(roots.Length==2&&roots.Select(e=>e.Owner).Distinct().Count()==2&&roots.All(e=>e.Lifetime==2),"two_distinct_closed_native_request_windows");
            Oracle.Release[1].TrySetResult(true);using(var response=await second) Check((int)response.StatusCode==200,"second_request_completed_first");
            Check(!first.IsCompleted,"first_http_request_still_pending");
            Oracle.Release[0].TrySetResult(true);using(var response=await first) Check((int)response.StatusCode==200,"first_request_completed_last");
            for(int slot=0;slot<2;slot++) {
                Check(ReferenceEquals(Oracle.Accepted[slot],Oracle.Executed[slot]),"actual_context_oracle_"+slot);
                Check(Oracle.Body[slot].Relation==(mode=="middleware-await"?3u:2u),"actual_action_native_relation_"+slot);
                if(mode=="action-await") Check(Oracle.Body[slot].Owner==roots[slot].Owner,"preawait_action_exact_owning_window_"+slot);
                else Check(Oracle.Body[slot].Owner==0,"postawait_no_owner_resurrection_"+slot);
            }
            var helper=Native.Read().Where(e=>e.Event.Target==5).ToArray();
            Check(helper.All(e=>e.Relation==3&&e.Owner==0),"postawait_helper_thread_token_cannot_supply_owner");
            Check(Native.Read().Count(e=>e.Event.Target==RootTarget&&e.Event.Phase==2)==2,"http_completion_does_not_extend_kickoff");
        } else if(mode=="framework-direct") {
            Check(Oracle.NetworkDeliveries==0,"no_accepted_server_request_before_direct_framework_call");
            await Oracle.DirectFramework!("/probe/sync/0");
            var direct=Native.Read();VerifySync(direct,Oracle.Body[0]);
            Check(Oracle.SyncCalls==1&&Oracle.NetworkDeliveries==0,"real_controller_and_framework_call_without_server_delivery");
            Check(ReferenceEquals(Oracle.Accepted[0],Oracle.Executed[0]),"mutable_context_identity_alone_cannot_certify_transport");
            // A real subsequent delivery has a distinct native root and keeps
            // the counterexample separate. No promotion is enabled in either.
            using(var response=await client.GetAsync("/probe/sync/1")) Check((int)response.StatusCode==200,"fresh_real_request_after_direct_framework_call");
            Check(Oracle.NetworkDeliveries==1,"independent_real_server_delivery_count");
            Check(Oracle.Body[1].Owner!=0&&Oracle.Body[1].Owner!=Oracle.Body[0].Owner,"direct_and_real_native_occurrences_not_merged");
        } else if(mode=="capacity") {
            for(int i=0;i<257;i++) { using var response=await client.GetAsync("/probe/sync/0");if((int)response.StatusCode!=200) throw new InvalidOperationException(); }
            Check(Oracle.SyncCalls==257,"owner_capacity_actual_requests_executed");
            Check(Native.OwnerState==2&&Native.OwnerFault==4&&Native.Read().Length==0,"owner_capacity_fails_closed");
            Check(Native.State==1&&Native.Fault==0,"owner_capacity_preserves_legacy_invocation_channel");
        } else {
            using(var response=await client.GetAsync("/probe/sync/0")) Check((int)response.StatusCode==200,"sync_http_completed");
            var records=Native.Read();
            if(mode=="disabled") Check(records.Length==0,"disabled_has_no_owner_wire");
            else if(mode=="wrong-owner") {
                Check(records.All(e=>e.Owner==0&&e.Relation==3),"exact_wrong_target_no_request_guess");
                Check(Oracle.SyncCalls==1,"wrong_target_keeps_actual_application_execution");
            } else if(mode=="nested") {
                var roots=records.Where(e=>e.Event.Target==RootTarget&&e.Event.Phase==1).ToArray();
                Check(roots.Length==2&&roots.All(e=>e.Relation==4&&e.Lifetime==3),"nested_framework_invocations_ambiguous");
                Check(records.Where(e=>e.Event.Target==1).All(e=>e.Relation==4),"nested_owner_invalidates_enclosing_controller");
                Check(Native.State==1&&Native.Fault==0&&Native.OwnerState==1,"nested_ambiguity_does_not_poison_native_channel");
                using(var response=await client.GetAsync("/probe/sync/1")) Check((int)response.StatusCode==200,"fresh_sibling_after_nested_ambiguity");
                var fresh=Native.Read().Where(e=>e.Event.Target==1&&e.Owner==Oracle.Body[1].Owner).ToArray();
                Check(fresh.Length==2&&fresh.All(e=>e.Relation==2&&e.Lifetime==2),"nested_ambiguity_scoped_to_affected_roots");
                Check(Native.Read().Where(e=>roots.Any(root=>root.Owner==e.Owner)).All(e=>e.Relation==4),"invalid_roots_never_revive_after_fresh_sibling");
            } else {
                VerifySync(records,Oracle.Body[0]);
                Check(ReferenceEquals(Oracle.Accepted[0],Oracle.Executed[0])!=(mode=="context-spoof"),
                    mode=="context-spoof"?"mutable_controller_context_does_not_choose_native_owner":"actual_accepted_context_equals_controller_context");
                using(var response=await client.GetAsync("/probe/skipped")) Check((int)response.StatusCode==409,"filter_short_circuit_http");
                Check(Oracle.SkippedCalls==0&&Native.Read().All(e=>e.Event.Target!=3),"filter_scope_not_actual_controller_method");
                using(var response=await client.GetAsync("/probe/throws")) Check((int)response.StatusCode==500,"throwing_controller_http");
                var throwing=Native.Read().Where(e=>e.Event.Target==4).ToArray();
                Check(throwing.Length==2&&throwing[0].Owner!=0&&throwing.All(e=>e.Owner==throwing[0].Owner&&e.Relation==2),"exception_exact_owner_pair");
                Check(throwing.Last().Event.Outcome==1,"exception_native_stop_is_unwind_leave");
            }
            if(mode!="disabled") {
                var before=Native.Read();
                using(var listener=new DiagnosticListener("Microsoft.AspNetCore")) {
                    listener.Write("Microsoft.AspNetCore.Hosting.HttpRequestIn.Start",new {httpContext=Oracle.Accepted[0],methodInfo=Methods[0]});
                    listener.Write("Microsoft.AspNetCore.Mvc.BeforeAction",new {actionDescriptor=Methods[0],httpContext=Oracle.Accepted[0]});
                }
                Check(Native.Read().Length==before.Length,"caller_created_events_cannot_create_owner_or_method");
                Check(Native.Read(1).Length==0,"undersized_destination_no_partial_certificate");
                Oracle.Orphan();
                Check(Native.Read().Where(e=>e.Event.Target==5).All(e=>e.Relation==3&&e.Owner==0),"before_after_request_orphans_no_owner");
                new ProbeController().Sync(0);
                var unowned=Native.Read().Where(e=>e.Event.Target==1).TakeLast(2).ToArray();
                Check(unowned.Length==2&&unowned.All(e=>e.Relation==3&&e.Owner==0),"actual_direct_controller_method_without_framework_owner");
            }
        }
        await host.StopAsync();
        Check(Native.State==1&&Native.Fault==0,"actual_body_and_native_channel_preserved");
        return Finish();
    }
    static void VerifySync(OwnerRecord[] records,OwnerRecord body)
    {
        var root=records.Where(e=>e.Event.Target==RootTarget).ToArray();var action=records.Where(e=>e.Event.Target==1).ToArray();
        Check(root.Length==2&&root[0].Event.Phase==1&&root[1].Event.Phase==2,"actual_framework_request_pair");
        Check(root.All(e=>e.Relation==1&&e.Owner==root[0].Event.Id&&e.Lifetime==2),"request_native_occurrence_closed");
        Check(action.Length==2&&action.All(e=>e.Relation==2&&e.Owner==root[0].Owner&&e.Lifetime==2),"controller_exact_framework_ancestor");
        Check(action[0].Event.Parent==root[0].Event.Id&&root[0].Event.Sequence<action[0].Event.Sequence&&
            action[1].Event.Sequence<root[1].Event.Sequence,"actual_native_parent_and_lifetime_order");
        Check(body.Owner==root[0].Owner&&body.Relation==2&&body.Lifetime==1,"body_observes_open_exact_native_owner");
        Check(records.Select(e=>e.Event.Sequence).SequenceEqual(Enumerable.Range(1,records.Length).Select(i=>(ulong)i)),"same_native_sequence_fence");
        Check(records.All(e=>e.Event.Target>=1&&e.Event.Target<=6&&e.Relation>=1&&e.Relation<=4),"identity_enum_allowlist");
    }
    static int Finish()
    {
        Emit(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,scope="NATIVE_REQUEST_CALL_WINDOW",confirmedClaims=0,wrongConfirmed=0});
        return failed==0?0:1;
    }
}
