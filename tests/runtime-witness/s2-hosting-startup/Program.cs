using System.Diagnostics;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.AspNetCore.Server.Kestrel.Transport.Sockets;
using System.IO.Pipes;

// This ordinary application has no reference to TRACE's hook or producer. The
// only hook read below is the TEST oracle; it does not confer claim authority.
[Route("startup")]
public sealed class OrdinaryController:ControllerBase
{
    internal static int SyncCalls,SkippedCalls,AsyncCalls,ThrowCalls,ValueTaskCalls;
    [HttpGet("sync")][MethodImpl(MethodImplOptions.NoInlining)]
    public IActionResult Sync(){SyncCalls++;return Ok();}
    [HttpGet("skipped")][ServiceFilter(typeof(SkipAction))][MethodImpl(MethodImplOptions.NoInlining)]
    public IActionResult Skipped(){SkippedCalls++;return Ok();}
    [HttpGet("async")][MethodImpl(MethodImplOptions.NoInlining)]
    public async Task<IActionResult> Async(){AsyncCalls++;await Task.Delay(5);return Ok();}
    [HttpGet("throws")][MethodImpl(MethodImplOptions.NoInlining)]
    public IActionResult Throws(){ThrowCalls++;throw new InvalidOperationException();}
    [HttpGet("value-task")][MethodImpl(MethodImplOptions.NoInlining)]
    public ValueTask<IActionResult> ValueTaskAction(){ValueTaskCalls++;return new ValueTask<IActionResult>(DelayedResult());}
    static async Task<IActionResult> DelayedResult(){await Task.Delay(15);return new OkResult();}
}
public sealed class SkipAction:IActionFilter
{
    public void OnActionExecuting(ActionExecutingContext context)=>context.Result=new StatusCodeResult(409);
    public void OnActionExecuted(ActionExecutedContext context) { }
}
sealed class ForeignServer:IServer
{
    public IFeatureCollection Features {get;}=new FeatureCollection();
    public Task StartAsync<T>(IHttpApplication<T> app,CancellationToken token) where T:notnull=>Task.CompletedTask;
    public Task StopAsync(CancellationToken token)=>Task.CompletedTask;
    public void Dispose() { }
}
sealed class ForeignTransport:IConnectionListenerFactory
{
    public ValueTask<IConnectionListener> BindAsync(EndPoint endpoint,CancellationToken token=default)=>throw new InvalidOperationException();
}
static class Program
{
    static int passed,failed;static readonly List<string> failures=[];
    static string observedCode="",observedState="",transportProfile="";static int receiving,methodSubjects,socketFactoryCalls;
    static void Check(bool value,string code){if(value)passed++;else {failed++;failures.Add(code);}}
    static string Hash(string path)=>Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(path))).ToLowerInvariant();
    static object Read()
    {
        var assembly=AppDomain.CurrentDomain.GetAssemblies().SingleOrDefault(a=>a.GetName().Name=="TraceRuntimeWitnessS2Hook");
        return assembly?.GetType("Trace.RuntimeWitness.Hosting.ReceivingHost")?.GetMethod("Read",BindingFlags.NonPublic|BindingFlags.Static)?.Invoke(null,null)
            ??new {State="UNVERIFIED",Code="UNVERIFIED_RW_S2_HOST_NOT_LOADED",Requests=0,Methods=Array.Empty<object>(),ConfirmedClaims=0};
    }
    static JsonElement Snapshot()=>JsonSerializer.SerializeToElement(Read());
    static void CheckNoClaim(JsonElement read)=>Check(read.GetProperty("ConfirmedClaims").GetInt32()==0,"native_observation_is_not_product_claim");
    static async Task<int> Main(string[] args)
    {
        try {return args[0]=="--application"?await App(args[1]):await Parent(args[0],args[1]);}
        catch(Exception error) {
            var text=error.Message;
            string detail=text.All(c=>char.IsLetterOrDigit(c)||c=='_')?text:"FRAMEWORK_EXCEPTION";
            Console.WriteLine(JsonSerializer.Serialize(new {state="FAIL",passed,failed=failed+1,failures,error=error.GetType().Name,detail,
                diagnostic=new {observedState,observedCode,receiving,methodSubjects},site=error.StackTrace?.Split('\n').FirstOrDefault()?.Trim().Split(" in ")[0]}));return 1;
        }
    }
    static async Task<int> Parent(string hook,string native)
    {
        var parser=Assembly.Load("Microsoft.AspNetCore.Server.Kestrel.Core").GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.HttpProtocol",true)!
            .GetNestedTypes(BindingFlags.NonPublic).Single(t=>t.Name.StartsWith("<ProcessRequests>",StringComparison.Ordinal)).GetMethod("MoveNext",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)!;
        var targets=new[]{parser}.Concat(new[]{"Sync","Skipped","Async","Throws","ValueTaskAction"}.Select(n=>typeof(OrdinaryController).GetMethod(n)!)).ToArray();
        var profiles=new List<object>();
        foreach(var profile in new[]{"clean","disabled","hook-pin","native-pin","profiler-disabled","native-path","duplicate","target-profile","custom-server","custom-transport","short-circuit","async-action","async-middleware","exception","value-task","wildcard","socket-options","mixed-listeners","named-pipe","minimal","fresh-clean"}) {
            var start=new ProcessStartInfo(Environment.GetEnvironmentVariable("DOTNET_HOST_PATH")??"dotnet") {UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
            foreach(var arg in new[]{typeof(Program).Assembly.Location,"--application",profile})start.ArgumentList.Add(arg);
            foreach(var key in new[]{"DOTNET_STARTUP_HOOKS","ASPNETCORE_HOSTINGSTARTUPASSEMBLIES","ASPNETCORE_PREVENTHOSTINGSTARTUP","ASPNETCORE_HOSTINGSTARTUPEXCLUDEASSEMBLIES","CORECLR_PROFILER_PATH","TRACE_RW_SPIKE_ASYNC_TARGETS","TRACE_RW_SPIKE_ASYNC_GC","TRACE_RW_SPIKE_CALLSITE_ONLY","DOTNET_MODIFIABLE_ASSEMBLIES"})start.Environment.Remove(key);
            start.Environment["DOTNET_STARTUP_HOOKS"]=hook;
            start.Environment["TRACE_RW_S2_ENABLE"]=profile=="disabled"?"0":"1";
            start.Environment["TRACE_RW_S2_HOOK_SHA256"]=profile=="hook-pin"?new string('0',64):Hash(hook);
            start.Environment["TRACE_RW_S2_NATIVE_SHA256"]=profile=="native-pin"?new string('0',64):Hash(native);
            start.Environment["TRACE_RW_S2_NATIVE_PATH"]=profile=="native-path"?hook:native;
            start.Environment["CORECLR_ENABLE_PROFILING"]=profile=="profiler-disabled"?"0":"1";
            start.Environment["CORECLR_PROFILER"]="{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
            start.Environment["CORECLR_PROFILER_PATH_64"]=native;
            start.Environment["TRACE_RW_SPIKE_TARGETS"]=string.Join(',',targets.Select(m=>m.Module.ModuleVersionId.ToString("D")+":"+m.MetadataToken.ToString("x8")));
            if(profile=="target-profile")start.Environment["TRACE_RW_SPIKE_TARGETS"]=string.Join(',',targets.Skip(1).Select(m=>m.Module.ModuleVersionId.ToString("D")+":"+m.MetadataToken.ToString("x8")));
            foreach(var key in new[]{"TRACE_RW_SPIKE_CALLSITE","TRACE_RW_SPIKE_CALLSITE_EXACT","TRACE_RW_SPIKE_REQUEST_TARGET"})start.Environment[key]="1";
            start.Environment["COMPlus_ReadyToRun"]="0";start.Environment["COMPlus_TieredCompilation"]="0";
            if(profile=="duplicate")start.Environment["DOTNET_STARTUP_HOOKS"]=hook+Path.PathSeparator+hook;
            using var child=Process.Start(start)!;var stdout=child.StandardOutput.ReadToEndAsync();var stderr=child.StandardError.ReadToEndAsync();
            try {await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(45));}catch {child.Kill(true);await child.WaitForExitAsync();throw;}
            string output=await stdout;await stderr;
            using var doc=JsonDocument.Parse(output);var result=doc.RootElement;
            Check(child.ExitCode==0&&result.GetProperty("state").GetString()=="PASS","fresh_profile_"+profile);
            passed+=result.GetProperty("passed").GetInt32();failed+=result.GetProperty("failed").GetInt32();
            foreach(var failure in result.GetProperty("failures").EnumerateArray())failures.Add(profile+":"+failure.GetString());
            if(result.TryGetProperty("error",out var error))failures.Add(profile+":"+error.GetString()+":"+result.GetProperty("detail").GetString()+":"+result.GetProperty("site").GetString());
            profiles.Add(new {profile,exit=child.ExitCode,passed=result.GetProperty("passed").GetInt32(),failed=result.GetProperty("failed").GetInt32(),
                diagnostic=result.GetProperty("diagnostic").Clone()});
        }
        Console.WriteLine(JsonSerializer.Serialize(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,profiles,
            scope="ACTUAL_HOSTING_STARTUP_RECEIVING_NATIVE",productCapability="DISABLED",confirmedClaims=0,wrongConfirmed=0,
            hookSha256=Hash(hook),nativeSha256=Hash(native)}));return failed==0?0:1;
    }
    static async Task<int> App(string profile)
    {
        string pipeName="trace-s2-fixture-"+Guid.NewGuid().ToString("N");
        var builder=Microsoft.Extensions.Hosting.Host.CreateDefaultBuilder().ConfigureLogging(l=>l.ClearProviders()).ConfigureWebHostDefaults(web=>
            web.UseUrls(profile=="wildcard"?"http://0.0.0.0:0":"http://127.0.0.1:0").ConfigureServices(services=> {
                transportProfile=string.Join('|',services.Where(s=>s.ServiceType==typeof(IConnectionListenerFactory)).Select(s=>
                    s.ImplementationType?.FullName??s.ImplementationInstance?.GetType().FullName??
                    s.ImplementationFactory?.Method.DeclaringType?.FullName+":"+s.ImplementationFactory?.Method.Module.Assembly.GetName().Name));
                services.AddControllers();services.AddScoped<SkipAction>();
                if(profile=="socket-options")services.Configure<SocketTransportOptions>(options=>options.CreateBoundListenSocket=endpoint=> {
                    socketFactoryCalls++;return SocketTransportOptions.CreateDefaultBoundListenSocket(endpoint);
                });
                if(profile=="custom-server") {services.RemoveAll<IServer>();services.AddSingleton<IServer,ForeignServer>();}
                if(profile=="custom-transport") {services.RemoveAll<IConnectionListenerFactory>();services.AddSingleton<IConnectionListenerFactory,ForeignTransport>();}
            }).ConfigureKestrel(options=> {
                if(profile is "mixed-listeners" or "named-pipe") {
                    options.Listen(IPAddress.Loopback,0);
                    if(profile=="mixed-listeners")options.Listen(IPAddress.Any,0);else options.ListenNamedPipe(pipeName);
                }
            }).Configure(app=> {
                if(profile=="async-middleware")app.Use(async(_,next)=>{await Task.Delay(5);await next();});
                app.UseRouting();app.UseEndpoints(e=>e.MapControllers());
            }));
        using IHost host=profile=="minimal"?MinimalHost():builder.Build();
        if(profile=="custom-transport") {
            // The untrusted transport cannot serve requests. Profile rejection
            // occurs during startup configuration, before any Bind attempt.
            var read=Snapshot();CheckNoClaim(read);
            Check(read.GetProperty("State").GetString()=="UNVERIFIED","foreign_transport_no_authority");
            Finish();return failed==0?0:1;
        }
        await host.StartAsync();
        var before=Snapshot();CheckNoClaim(before);
        Check(before.GetProperty("Methods").GetArrayLength()==0,"no_method_before_delivery");
        var server=host.Services.GetRequiredService<IServer>();
        if(profile!="custom-server") {
            var addresses=server.Features.Get<IServerAddressesFeature>()!.Addresses;
            var address=profile is "mixed-listeners" or "named-pipe"?addresses.Single(a=>a.StartsWith("http://127.0.0.1:",StringComparison.Ordinal)):addresses.Single();
            using var client=new HttpClient {BaseAddress=new UriBuilder(address){Host="127.0.0.1"}.Uri,Timeout=TimeSpan.FromSeconds(10)};
            string route=profile switch {"short-circuit"=>"skipped","async-action"=>"async","exception"=>"throws","value-task"=>"value-task",_=>"sync"};
            using var response=await client.GetAsync("/startup/"+route);
            Check((int)response.StatusCode==(profile=="short-circuit"?409:profile=="exception"?500:200),"ordinary_application_behavior_preserved");
            var deadline=Stopwatch.StartNew();JsonElement read;
            do {await Task.Delay(5);read=Snapshot();}while(read.GetProperty("State").GetString()=="OBSERVED"&&read.GetProperty("Requests").GetInt32()==0&&deadline.ElapsedMilliseconds<1000);
            CheckNoClaim(read);
            observedCode=read.GetProperty("Code").GetString()!;observedState=read.GetProperty("State").GetString()!;
            receiving=read.GetProperty("Requests").GetInt32();methodSubjects=read.GetProperty("Methods").GetArrayLength();
            bool positive=profile is "clean" or "fresh-clean" or "exception" or "minimal" or "mixed-listeners" or "named-pipe";
            var methods=read.GetProperty("Methods").EnumerateArray().ToArray();
            Check(methods.Length==(positive?1:0),"actual_native_method_count");
            if(positive&&methods.Length==1) {
                var method=typeof(OrdinaryController).GetMethod(profile=="exception"?"Throws":"Sync")!;var proof=methods[0];
                Check(proof.GetProperty("Mvid").GetGuid()==method.Module.ModuleVersionId&&proof.GetProperty("MethodToken").GetInt32()==method.MetadataToken,"independent_executed_method_identity");
                Check(proof.GetProperty("Request").GetUInt64()>0&&proof.GetProperty("Connection").GetUInt64()>0&&proof.GetProperty("Ordinal").GetUInt32()==1&&proof.GetProperty("Invocation").GetUInt64()>0,"owning_real_receiving_occurrence");
                Check(proof.GetProperty("Outcome").GetUInt32()==(profile=="exception"?1u:0u),"independent_outcome_oracle");
                Check((profile=="exception"?OrdinaryController.ThrowCalls:OrdinaryController.SyncCalls)==1,"independent_body_oracle");
            }
            if(profile=="short-circuit")Check(OrdinaryController.SkippedCalls==0,"filter_does_not_execute_action");
            if(profile=="async-action")Check(OrdinaryController.AsyncCalls==1,"async_body_seen_but_profile_unverified");
            if(profile=="value-task")Check(OrdinaryController.ValueTaskCalls==1,"non_async_value_task_body_seen_but_profile_unverified");
            if(profile=="wildcard")Check(OrdinaryController.SyncCalls==1&&receiving==0,"wildcard_serves_without_receiving_authority");
            if(profile=="socket-options")Check(socketFactoryCalls==1&&OrdinaryController.SyncCalls==1,"application_socket_factory_preserved_without_authority");
            if(profile is "mixed-listeners" or "named-pipe") {
                var handler=new SocketsHttpHandler {UseProxy=false};
                string unsupported=profile=="mixed-listeners"?new UriBuilder(addresses.Single(a=>a.StartsWith("http://0.0.0.0:",StringComparison.Ordinal))){Host="127.0.0.1"}.Uri.ToString():"http://localhost";
                if(profile=="named-pipe")handler.ConnectCallback=async(_,token)=> {
                    var pipe=new NamedPipeClientStream(".",pipeName,PipeDirection.InOut,PipeOptions.Asynchronous);
                    try {await pipe.ConnectAsync(token);return pipe;}catch {pipe.Dispose();throw;}
                };
                using var other=new HttpClient(handler){BaseAddress=new Uri(unsupported),Timeout=TimeSpan.FromSeconds(10)};
                using var unowned=await other.GetAsync("/startup/sync");
                Check((int)unowned.StatusCode==200&&OrdinaryController.SyncCalls==2,"unsupported_listener_application_body_preserved");
                var after=Snapshot();CheckNoClaim(after);
                Check(after.GetProperty("Requests").GetInt32()==1&&after.GetProperty("Methods").GetArrayLength()==1,"unsupported_listener_does_not_borrow_or_revoke_sibling");
                Check(methods.Length==1&&after.GetProperty("Methods").GetArrayLength()==1&&
                    after.GetProperty("Methods")[0].GetProperty("Invocation").GetUInt64()==methods[0].GetProperty("Invocation").GetUInt64(),"same_sibling_invocation_survives_unsupported_listener");
                using var fresh=await client.GetAsync("/startup/sync");
                var until=Stopwatch.StartNew();var again=Snapshot();
                while(again.GetProperty("Requests").GetInt32()<2&&until.ElapsedMilliseconds<1000){await Task.Delay(5);again=Snapshot();}
                Check((int)fresh.StatusCode==200&&OrdinaryController.SyncCalls==3&&again.GetProperty("Methods").GetArrayLength()==2,"fresh_owned_sibling_after_unsupported_listener");
            }
        }
        await host.StopAsync();var closed=Snapshot();CheckNoClaim(closed);
        Check(closed.GetProperty("Methods").GetArrayLength()==0,"stop_revokes_prior_native_subjects");
        Finish();return failed==0?0:1;
    }
    static IHost MinimalHost()
    {
        var builder=WebApplication.CreateBuilder(new WebApplicationOptions {Args=[]});
        builder.Logging.ClearProviders();builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddControllers();builder.Services.AddScoped<SkipAction>();
        var app=builder.Build();app.MapControllers();return app;
    }
    static void Finish()=>Console.WriteLine(JsonSerializer.Serialize(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,
        diagnostic=new {observedState,observedCode,receiving,methodSubjects,transportProfile}}));
}
