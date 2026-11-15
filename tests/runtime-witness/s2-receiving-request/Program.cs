using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Connections.Features;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Trace.ReceivingRequestSpike;

static class Oracle
{
    internal static ReceivingRequestRuntime Runtime=null!;
    internal static readonly TaskCompletionSource<bool>[] Started=[Signal(),Signal()],Release=[Signal(),Signal()];
    internal static readonly ulong[] Owners=new ulong[2],After=new ulong[2];
    internal static readonly ulong[] ActualRequest=new ulong[2];
    internal static readonly List<ulong> SyncRequests=[];
    internal static readonly HttpContext?[] Contexts=new HttpContext?[2];
    internal static readonly IFeatureCollection?[] Features=new IFeatureCollection?[2];
    internal static int SyncCalls,SkippedCalls,Deliveries,DiagnosticStarts,DiagnosticStops;
    internal static Func<IFeatureCollection,Task>? Direct;
    internal static Func<Task>? Stolen;
    internal static ulong DirectOwner;
    internal static bool SpoofContext;
    internal static bool Retry;
    internal static TaskCompletionSource<bool> RaceServerPhase=Signal();
    internal static TaskCompletionSource<bool> Signal()=>new(TaskCreationOptions.RunContinuationsAsynchronously);
}
sealed class Skip:IActionFilter
{
    public void OnActionExecuting(ActionExecutingContext context)=>context.Result=new StatusCodeResult(409);
    public void OnActionExecuted(ActionExecutedContext context) { }
}
[Route("receive")]
public sealed class ReceiveController:ControllerBase
{
    [HttpGet("sync/{slot:int}")][MethodImpl(MethodImplOptions.NoInlining)]
    public IActionResult Sync(int slot) {
        Oracle.ActualRequest[slot]=Oracle.Runtime.Owning(HttpContext);
        Oracle.SyncRequests.Add(Oracle.ActualRequest[slot]);
        if(Oracle.SpoofContext)ControllerContext=new ControllerContext {HttpContext=new DefaultHttpContext()};
        Oracle.SyncCalls++;Oracle.Contexts[slot]=HttpContext;Oracle.Features[slot]=HttpContext.Features;
        Oracle.Owners[slot]=Oracle.Runtime.Owning(HttpContext);
        return Oracle.Retry&&Oracle.SyncCalls==1?StatusCode(503):Ok();
    }
    [HttpGet("wait/{slot:int}")][MethodImpl(MethodImplOptions.NoInlining)]
    public async Task<IActionResult> Wait(int slot) {
        Oracle.Contexts[slot]=HttpContext;Oracle.Owners[slot]=Oracle.Runtime.Owning(HttpContext);Oracle.Started[slot].TrySetResult(true);
        await Oracle.Release[slot].Task;Oracle.After[slot]=Oracle.Runtime.Owning(HttpContext);return Ok();
    }
    [HttpGet("skip")][ServiceFilter(typeof(Skip))]
    public IActionResult Skipped() {Oracle.SkippedCalls++;return Ok();}
    [HttpGet("throws")][MethodImpl(MethodImplOptions.NoInlining)]
    public IActionResult Throws() {
        Oracle.ActualRequest[0]=Oracle.Runtime.Owning(HttpContext);throw new InvalidOperationException();
    }
}
sealed class Server(IServer inner,ReceivingRequestRuntime runtime):IServer
{
    public IFeatureCollection Features=>inner.Features;
    public Task StartAsync<T>(IHttpApplication<T> application,CancellationToken token) where T:notnull {
        var wrapped=runtime.Wrap(application);
        Oracle.Direct=async features=> {var context=wrapped.CreateContext(features);
            var http=context.GetType().GetProperty("HttpContext")?.GetValue(context) as HttpContext;
            Oracle.DirectOwner=http==null?0:runtime.Owning(http);
            try {await wrapped.ProcessRequestAsync(context);}finally {wrapped.DisposeContext(context,null);}};
        Oracle.Stolen=()=>Oracle.Direct!(Oracle.Features[0]!);
        return inner.StartAsync(wrapped,token);
    }
    public Task StopAsync(CancellationToken token)=>inner.StopAsync(token);
    public void Dispose()=>inner.Dispose();
}
sealed class Diagnostics:IObserver<DiagnosticListener>,IObserver<KeyValuePair<string,object?>>,IDisposable
{
    readonly List<IDisposable> leases=[];
    public void OnNext(DiagnosticListener listener) {
        if(listener.Name=="Microsoft.AspNetCore")leases.Add(listener.Subscribe(this,key=>key is "Microsoft.AspNetCore.Mvc.BeforeAction" or "Microsoft.AspNetCore.Mvc.AfterAction"));
    }
    public void OnNext(KeyValuePair<string,object?> value) {
        if(value.Key=="Microsoft.AspNetCore.Mvc.BeforeAction")Interlocked.Increment(ref Oracle.DiagnosticStarts);
        else if(value.Key=="Microsoft.AspNetCore.Mvc.AfterAction")Interlocked.Increment(ref Oracle.DiagnosticStops);
    }
    public void OnError(Exception _) { }
    public void OnCompleted() { }
    public void Dispose() {foreach(var lease in leases)lease.Dispose();}
}
sealed class FakeApplication:IHttpApplication<object>
{
    public object CreateContext(IFeatureCollection features)=>new object();
    public Task ProcessRequestAsync(object context)=>Task.CompletedTask;
    public void DisposeContext(object context,Exception? exception) { }
}
internal static class Program
{
    static int passed,failed;static readonly List<string> failures=[];
    static void Check(bool condition,string code) {if(condition)passed++;else {failed++;failures.Add(code);}}
    // The pure callsite profile caches this exact method; it emits no ELT/owner.
    static readonly MethodInfo CacheTarget=NativeParserAuthority.Parser;
    static readonly MethodInfo[] InvokeTargets=[CacheTarget,typeof(ReceiveController).GetMethod("Sync")!,typeof(ReceiveController).GetMethod("Wait")!,typeof(ReceiveController).GetMethod("Skipped")!,typeof(ReceiveController).GetMethod("Throws")!,NativeParserAuthority.ResponseCallbacks];
    static void Emit(object value)=>Console.WriteLine(JsonSerializer.Serialize(value));
    static async Task<int> Main(string[] args) {
        try {
            if(args.Length==3&&args[0]=="--fixture")return await Fixture(args[1],args[2]);
            if(args.Length==1)return await Parent(Path.GetFullPath(args[0]));return 3;
        } catch(Exception error) {Emit(new {state="FAIL",code="RECEIVING_REQUEST_FIXTURE_FAILED",error=error.GetType().Name,passed,failed,failures,confirmedClaims=0,wrongConfirmed=0});return 1;}
    }
    static async Task<int> Parent(string native) {
        string self=typeof(Program).Assembly.Location;
        var pins=new[]{native,self,CacheTarget.Module.Assembly.Location,typeof(Microsoft.AspNetCore.Server.Kestrel.Transport.Sockets.SocketTransportFactory).Assembly.Location,NativeParserAuthority.HostingApplication.Assembly.Location}
            .Select(path=>new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read)).ToArray();
        try {
            var hashes=pins.Select(p=>Convert.ToHexString(SHA256.HashData(p)).ToLowerInvariant()).ToArray();var rows=new List<object>();int joined=0;
            var profiles=new[]{"clean","direct-framework","stolen-features","fake-diagnostics","concurrent","middleware-await","short-circuit","capacity","disabled",
                "controller-clean","controller-direct","controller-middleware-await","controller-short-circuit","controller-context-spoof","controller-retry","controller-fake-diagnostics","controller-exception",
                "missing-parser","invalid-only","mixed-owner","only-no-callsite","invalid-exact","copied-socket","fresh-clean",
                "controller-peer-window","controller-peer-abort","controller-peer-replay",
                "controller-response-length","controller-response-chunk","controller-response-short","controller-response-mid-abort","controller-response-no-chunk-end",
                "controller-response-race-pos","controller-response-race-neg-1","controller-response-race-neg-2","controller-response-race-neg-3","controller-response-race-neg-4"};
            string? selected=Environment.GetEnvironmentVariable("TRACE_RECEIVING_PROFILES");
            if(!string.IsNullOrEmpty(selected)) {
                var wanted=selected.Split(',').Select(p=>p switch {
                    "race-pos"=>"controller-response-race-pos",
                    "race-neg-1"=>"controller-response-race-neg-1",
                    "race-neg-2"=>"controller-response-race-neg-2",
                    "race-neg-3"=>"controller-response-race-neg-3",
                    "race-neg-4"=>"controller-response-race-neg-4",
                    _=>p
                }).ToArray();
                if(wanted.Distinct().Count()!=wanted.Length||wanted.Any(p=>!profiles.Contains(p)))throw new InvalidOperationException("RECEIVING_PROFILE_SELECTION_INVALID");
                profiles=wanted;
            }
            foreach(string profile in profiles) {
                bool invocation=profile.StartsWith("controller-",StringComparison.Ordinal);
                var start=new ProcessStartInfo(Environment.GetEnvironmentVariable("DOTNET_HOST_PATH")??"dotnet") {UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
                start.ArgumentList.Add(self);start.ArgumentList.Add("--fixture");start.ArgumentList.Add(profile);start.ArgumentList.Add(native);
                foreach(var key in new[]{"DOTNET_STARTUP_HOOKS","CORECLR_PROFILER_PATH","COR_ENABLE_PROFILING","TRACE_RW_SPIKE_REQUEST_TARGET","TRACE_RW_SPIKE_ASYNC_TARGETS","TRACE_RW_SPIKE_ASYNC_GC","TRACE_RW_SPIKE_CALLSITE_ONLY","TRACE_RW_SPIKE_CALLSITE_EXACT"})start.Environment.Remove(key);
                start.Environment["CORECLR_ENABLE_PROFILING"]="1";start.Environment["CORECLR_PROFILER"]="{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";start.Environment["CORECLR_PROFILER_PATH_64"]=native;
                start.Environment["TRACE_RW_SPIKE_TARGETS"]=string.Join(",",(invocation?InvokeTargets:profile=="missing-parser"?[InvokeTargets[1]]:[CacheTarget]).Select(m=>m.Module.ModuleVersionId.ToString("D")+":"+m.MetadataToken.ToString("x8")));
                if(profile=="disabled")start.Environment.Remove("TRACE_RW_SPIKE_CALLSITE");else {
                    start.Environment["TRACE_RW_SPIKE_CALLSITE"]="1";
                    if(invocation) {start.Environment["TRACE_RW_SPIKE_CALLSITE_EXACT"]="1";start.Environment["TRACE_RW_SPIKE_REQUEST_TARGET"]="1";}
                    else start.Environment["TRACE_RW_SPIKE_CALLSITE_ONLY"]="1";
                }
                if(profile=="invalid-only")start.Environment["TRACE_RW_SPIKE_CALLSITE_ONLY"]="2";
                if(profile=="mixed-owner")start.Environment["TRACE_RW_SPIKE_REQUEST_TARGET"]="1";
                if(profile=="only-no-callsite")start.Environment.Remove("TRACE_RW_SPIKE_CALLSITE");
                if(profile=="invalid-exact")start.Environment["TRACE_RW_SPIKE_CALLSITE_EXACT"]="2";
                start.Environment["DOTNET_MODIFIABLE_ASSEMBLIES"]="";
                start.Environment["COMPlus_ReadyToRun"]="0";start.Environment["COMPlus_TieredCompilation"]="0";
                using var child=Process.Start(start)!;var output=child.StandardOutput.ReadToEndAsync();var stderr=child.StandardError.ReadToEndAsync();
                try {await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(60));}catch {child.Kill(true);await child.WaitForExitAsync();throw;}
                using var document=JsonDocument.Parse(await output);await stderr;var root=document.RootElement;
                int cp=root.GetProperty("passed").GetInt32(),cf=root.GetProperty("failed").GetInt32();bool ok=child.ExitCode==0&&root.GetProperty("state").GetString()=="PASS";
                Check(ok,"profile_"+profile);passed+=cp;failed+=cf;
                if(!ok) {if(root.TryGetProperty("error",out var error))failures.Add(profile+":"+error.GetString());
                    if(root.TryGetProperty("failures",out var errors))foreach(var code in errors.EnumerateArray())failures.Add(profile+":"+code.GetString());}
                int facts=root.TryGetProperty("methodOccurrences",out var count)?count.GetInt32():0;joined+=facts;
                rows.Add(new {profile,exit=child.ExitCode,passed=cp,failed=cf,methodOccurrences=facts});
            }
            Check(pins.Select((p,i)=> {p.Position=0;return Convert.ToHexString(SHA256.HashData(p)).ToLowerInvariant()==hashes[i];}).All(x=>x),"owned_artifact_pins_intact");
            Emit(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,profiles=rows,methodOccurrences=joined,artifactHashes=hashes,scope="LOCAL_HTTP1_ACCEPTED_PARSER_REQUEST_SPIKE",requestOwnership="NOT_PROVEN",sourceClosure="UNVERIFIED",productCapability="DISABLED",confirmedClaims=0,wrongConfirmed=0});
            return failed==0?0:1;
        } finally {foreach(var pin in pins)pin.Dispose();}
    }
    static async Task<IHost> Host(ReceivingRequestRuntime runtime,string profile) {
        var host=Microsoft.Extensions.Hosting.Host.CreateDefaultBuilder().ConfigureLogging(logging=>logging.ClearProviders())
            .ConfigureWebHostDefaults(web=>web.UseUrls("http://127.0.0.1:0").ConfigureServices(services=> {
                services.AddControllers();services.AddScoped<Skip>();services.RemoveAll<IConnectionListenerFactory>();services.AddSingleton(runtime.TransportFactory);
                var descriptor=services.Last(s=>s.ServiceType==typeof(IServer));services.Remove(descriptor);
                services.AddSingleton<IServer>(provider=>new Server((IServer)(descriptor.ImplementationFactory?.Invoke(provider)??ActivatorUtilities.CreateInstance(provider,descriptor.ImplementationType!)),runtime));
            }).Configure(builder=> {
                if(profile.StartsWith("controller-response-",StringComparison.Ordinal))builder.Run(async context=> {
                    if(profile=="controller-response-race-pos") {
                        context.Response.ContentLength=4;
                        await context.Response.WriteAsync("abcd");
                        await context.Response.Body.FlushAsync();
                        await context.Response.CompleteAsync();
                        Oracle.RaceServerPhase.TrySetResult(true);
                        var aborted=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                        using var r1=context.RequestAborted.Register(()=>aborted.TrySetResult(true));
                        using var r2=context.Features.Get<IConnectionLifetimeFeature>()?.ConnectionClosed.Register(()=>aborted.TrySetResult(true));
                        if(context.RequestAborted.IsCancellationRequested)aborted.TrySetResult(true);
                        try { await aborted.Task.WaitAsync(TimeSpan.FromSeconds(10)); } catch { }
                        return;
                    }
                    if(profile=="controller-response-race-neg-1") {
                        context.Response.ContentLength=8;
                        await context.Response.WriteAsync("abcd");
                        await context.Response.Body.FlushAsync();
                        Oracle.RaceServerPhase.TrySetResult(true);
                        var aborted=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                        using var r1=context.RequestAborted.Register(()=>aborted.TrySetResult(true));
                        using var r2=context.Features.Get<IConnectionLifetimeFeature>()?.ConnectionClosed.Register(()=>aborted.TrySetResult(true));
                        if(context.RequestAborted.IsCancellationRequested)aborted.TrySetResult(true);
                        try { await aborted.Task.WaitAsync(TimeSpan.FromSeconds(10)); } catch { }
                        try { await context.Response.WriteAsync("efgh"); } catch { }
                        return;
                    }
                    if(profile=="controller-response-race-neg-2") {
                        context.Response.ContentLength=10;
                        await context.Response.WriteAsync("abcd");
                        await context.Response.Body.FlushAsync();
                        Oracle.RaceServerPhase.TrySetResult(true);
                        var aborted=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                        using var r1=context.RequestAborted.Register(()=>aborted.TrySetResult(true));
                        using var r2=context.Features.Get<IConnectionLifetimeFeature>()?.ConnectionClosed.Register(()=>aborted.TrySetResult(true));
                        if(context.RequestAborted.IsCancellationRequested)aborted.TrySetResult(true);
                        try { await aborted.Task.WaitAsync(TimeSpan.FromSeconds(10)); } catch { }
                        return;
                    }
                    if(profile=="controller-response-race-neg-3") {
                        await context.Response.WriteAsync("abcd");
                        await context.Response.Body.FlushAsync();
                        Oracle.RaceServerPhase.TrySetResult(true);
                        var aborted=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                        using var r1=context.RequestAborted.Register(()=>aborted.TrySetResult(true));
                        using var r2=context.Features.Get<IConnectionLifetimeFeature>()?.ConnectionClosed.Register(()=>aborted.TrySetResult(true));
                        if(context.RequestAborted.IsCancellationRequested)aborted.TrySetResult(true);
                        try { await aborted.Task.WaitAsync(TimeSpan.FromSeconds(10)); } catch { }
                        return;
                    }
                    if(profile=="controller-response-race-neg-4") {
                        context.Response.ContentLength=4;
                        await context.Response.Body.WriteAsync("abcd"u8.ToArray());
                        Oracle.RaceServerPhase.TrySetResult(true);
                        var aborted=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                        using var r1=context.RequestAborted.Register(()=>aborted.TrySetResult(true));
                        using var r2=context.Features.Get<IConnectionLifetimeFeature>()?.ConnectionClosed.Register(()=>aborted.TrySetResult(true));
                        if(context.RequestAborted.IsCancellationRequested)aborted.TrySetResult(true);
                        try { await aborted.Task.WaitAsync(TimeSpan.FromSeconds(10)); } catch { }
                        return;
                    }
                    context.Response.OnCompleted(()=> {context.Abort();return Task.CompletedTask;});
                    bool chunk=profile is "controller-response-chunk" or "controller-response-no-chunk-end";
                    if(!chunk)context.Response.ContentLength=4;
                    await context.Response.WriteAsync(profile is "controller-response-short" or "controller-response-mid-abort"?"ab":"abcd");
                    if(profile is "controller-response-mid-abort" or "controller-response-no-chunk-end")context.Abort();
                });
                builder.Use(async(context,next)=> {Interlocked.Increment(ref Oracle.Deliveries);if(profile is "middleware-await" or "controller-middleware-await")await Task.Delay(5);await next(context);});
                builder.UseRouting();builder.UseEndpoints(endpoints=>endpoints.MapControllers());
            })).Build();await host.StartAsync();return host;
    }
    static IFeatureCollection Synthetic() {
        var features=new FeatureCollection();features.Set<IHttpRequestFeature>(new HttpRequestFeature {Method="GET",Path="/receive/sync/0",Protocol="HTTP/1.1"});
        features.Set<IHttpResponseFeature>(new HttpResponseFeature());features.Set<IHttpResponseBodyFeature>(new StreamResponseBodyFeature(Stream.Null));return features;
    }
    static async Task<int> Fixture(string profile,string native) {
        using var authority=new NativeParserAuthority(native);using var logging=LoggerFactory.Create(_=>{});
        using var runtime=new ReceivingRequestRuntime(authority,logging,profile=="capacity"?2:256);Oracle.Runtime=runtime;
        bool unavailable=profile is "disabled" or "missing-parser" or "invalid-only" or "mixed-owner" or "only-no-callsite" or "invalid-exact";
        Oracle.SpoofContext=profile=="controller-context-spoof";Oracle.Retry=profile=="controller-retry";
        Oracle.RaceServerPhase=Oracle.Signal();
        using var diagnostic=new Diagnostics();using var all=DiagnosticListener.AllListeners.Subscribe(diagnostic);using var host=await Host(runtime,profile);
        try {runtime.Wrap(new FakeApplication());Check(false,"custom_http_application_rejected");}
        catch(InvalidOperationException) {Check(true,"custom_http_application_rejected");}
        string address=host.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        using var client=new HttpClient(new SocketsHttpHandler {UseProxy=false,MaxConnectionsPerServer=2}) {BaseAddress=new Uri(address),Timeout=TimeSpan.FromSeconds(20)};
        if(profile.StartsWith("controller-response-",StringComparison.Ordinal)) {
            if(profile.StartsWith("controller-response-race-",StringComparison.Ordinal)) {
                var uri=new Uri(address);
                using(var socket=new System.Net.Sockets.Socket(System.Net.Sockets.AddressFamily.InterNetwork,System.Net.Sockets.SocketType.Stream,System.Net.Sockets.ProtocolType.Tcp)) {
                    await socket.ConnectAsync(uri.Host,uri.Port);
                    var req=System.Text.Encoding.ASCII.GetBytes("GET /completion HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
                    await socket.SendAsync(req);
                    if(profile=="controller-response-race-pos") {
                        var buf=new byte[1024];
                        int total=0;
                        while(total<buf.Length) {
                            int r=await socket.ReceiveAsync(buf.AsMemory(total,buf.Length-total));
                            if(r<=0)break;
                            total+=r;
                            if(System.Text.Encoding.ASCII.GetString(buf,0,total).Contains("abcd"))break;
                        }
                    }
                    try { await Oracle.RaceServerPhase.Task.WaitAsync(TimeSpan.FromSeconds(10)); } catch { }
                    socket.LingerState=new System.Net.Sockets.LingerOption(true,0);
                    socket.Dispose();
                }
            } else {
                try {using var response=await client.GetAsync("/completion");await response.Content.ReadAsByteArrayAsync();}
                catch(HttpRequestException) { }
            }
            var until=Stopwatch.StartNew();
            while(!runtime.Snapshot().Any(r=>r.State is ReceiveState.Completed or ReceiveState.Invalid)&&until.Elapsed<TimeSpan.FromSeconds(10))await Task.Delay(5);
            var row=runtime.Snapshot().Single();
            bool positive=profile is "controller-response-length" or "controller-response-chunk" or "controller-response-race-pos";
            Check(row.State==ReceiveState.Completed,"completion_native_retirement");
            Check((row.Outcome==0)==positive,"completed_flush_before_late_abort_or_incomplete_framing_fault");
            var flags=BindingFlags.Instance|BindingFlags.NonPublic;
            var item=((System.Collections.IEnumerable)typeof(ReceivingRequestRuntime).GetField("retained",flags)!.GetValue(runtime)!).Cast<object>().Single();
            var seal=item.GetType().GetField("ResponseSeal",flags)!.GetValue(item);
            if(positive&&seal==null) {
                failures.Add("response_seal_observation_"+item.GetType().GetField("ResponseSealObservation",flags)!.GetValue(item));
                failures.Add("response_callback_identity_"+JsonSerializer.Serialize(authority.ResponseCallbackObservation));
            }
            Check((seal!=null)==positive,"same_request_response_seal_only_after_full_frame_successful_flush_native_completed");
            Check(item.GetType().GetField("FaultFlags",flags)!.GetValue(item) is uint fault&&(positive?fault==0:fault!=0),"abort_fault_flags_are_scoped_to_unsealed_response");
        }
        else if(profile.StartsWith("controller-peer-",StringComparison.Ordinal)) {
            string trace=Guid.NewGuid().ToString("N"),parent="1111111111111111";
            async Task SendPeer(string t,string p) {
                using var message=new HttpRequestMessage(HttpMethod.Get,"/receive/sync/1");
                message.Headers.Add("traceparent","00-"+t+"-"+p+"-01");message.Headers.ConnectionClose=true;
                using var response=await client.SendAsync(message);await response.Content.ReadAsByteArrayAsync();
                Check((int)response.StatusCode==200,"peer_completed_http_oracle");
            }
            async Task WaitRetired(ulong id) {
                var until=Stopwatch.StartNew();
                while(!runtime.Snapshot().Any(r=>r.Request==id&&r.State is ReceiveState.Completed or ReceiveState.Invalid)&&until.Elapsed<TimeSpan.FromSeconds(10))await Task.Delay(5);
                Check(runtime.Snapshot().Any(r=>r.Request==id&&r.State is ReceiveState.Completed or ReceiveState.Invalid),"peer_native_retirement_fence");
            }
            if(profile=="controller-peer-abort") {
                var uri=new Uri(address);
                using(var socket=new System.Net.Sockets.Socket(System.Net.Sockets.AddressFamily.InterNetwork,System.Net.Sockets.SocketType.Stream,System.Net.Sockets.ProtocolType.Tcp)) {
                    await socket.ConnectAsync(uri.Host,uri.Port);
                    var bytes=System.Text.Encoding.ASCII.GetBytes("GET /receive/wait/0 HTTP/1.1\r\nHost: localhost\r\ntraceparent: 00-"+trace+"-"+parent+"-01\r\n\r\n");
                    await socket.SendAsync(bytes);Array.Clear(bytes);
                    await Oracle.Started[0].Task.WaitAsync(TimeSpan.FromSeconds(10));
                    Check(runtime.TransportPeer(Oracle.Owners[0])==null,"peer_processing_candidate_is_not_a_seal");
                    Check(runtime.DocumentPeer(Oracle.Owners[0])==null,"g8_document_processing_candidate_is_not_a_seal");
                    var aborted=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                    using var lease=Oracle.Contexts[0]!.RequestAborted.Register(()=>aborted.TrySetResult());
                    socket.LingerState=new System.Net.Sockets.LingerOption(true,0);socket.Dispose();
                    await aborted.Task.WaitAsync(TimeSpan.FromSeconds(10));
                }
                Oracle.Release[0].TrySetResult(true);await WaitRetired(Oracle.Owners[0]);
                Check(runtime.Snapshot().Single(r=>r.Request==Oracle.Owners[0]).Outcome!=0&&runtime.TransportPeer(Oracle.Owners[0])==null,"actual_tcp_reset_before_retirement_cannot_seal_peer");
                Check(runtime.DocumentPeer(Oracle.Owners[0])==null,"g8_document_actual_tcp_reset_cannot_seal_peer");
            }
            await SendPeer(trace,profile=="controller-peer-abort"?"2222222222222222":parent);
            ulong good=Oracle.Owners[1];await WaitRetired(good);
            var peerFlags=BindingFlags.NonPublic|BindingFlags.Instance;
            var peerRow=((System.Collections.IEnumerable)typeof(ReceivingRequestRuntime).GetField("retained",peerFlags)!.GetValue(runtime)!).Cast<object>()
                .Single(r=>(ulong)r.GetType().GetField("Id",peerFlags)!.GetValue(r)! == good);
            var accepted=peerRow.GetType().GetField("Accepted",peerFlags)!.GetValue(peerRow)!;
            var connection=(ConnectionContext)accepted.GetType().GetField("Context",peerFlags)!.GetValue(accepted)!;
            var closeFence=Stopwatch.StartNew();while(!connection.ConnectionClosed.IsCancellationRequested&&closeFence.Elapsed<TimeSpan.FromSeconds(10))await Task.Delay(5);
            Check(connection.ConnectionClosed.IsCancellationRequested,"completed_exact_accepted_tcp_connection_is_closed_oracle");
            var peer=runtime.TransportPeer(good);
            Check(peer?.ServerPid==Environment.ProcessId&&peer?.ClientPid==Environment.ProcessId,"completed_peer_window_has_exact_process_oracle");
            Check(runtime.TransportPeer(good)==peer&&peer!=null,"closed_connection_retains_same_immutable_peer");
            if(profile=="controller-peer-window") {
                // Test-owned corruption of retained identities cannot select a
                // different window or mint a missing seal. No product seam.
                var flags=BindingFlags.NonPublic|BindingFlags.Instance;
                var row=((System.Collections.IEnumerable)typeof(ReceivingRequestRuntime).GetField("retained",flags)!.GetValue(runtime)!).Cast<object>().Single(r=>(ulong)r.GetType().GetField("Id",flags)!.GetValue(r)! == good);
                var ordinal=row.GetType().GetField("Ordinal",flags)!;var original=ordinal.GetValue(row);
                ordinal.SetValue(row,(uint)original!+1);
                Check(runtime.TransportPeer(good)==null,"record_occurrence_seal_mismatch_rejected");ordinal.SetValue(row,original);
                var seal=row.GetType().GetField("SealedPeer",flags)!;var saved=seal.GetValue(row);seal.SetValue(row,null);
                Check(runtime.TransportPeer(good)==null,"outside_window_claim_lookup_cannot_mint_missing_seal");seal.SetValue(row,saved);
                Check(peer!=null&&!TcpProcessOwnership.ProcessesMatch(peer.Value with {ServerTicks=peer.Value.ServerTicks+1})&&
                    !TcpProcessOwnership.ProcessesMatch(peer.Value with {ClientTicks=peer.Value.ClientTicks+1}),"restarted_server_or_client_process_identity_rejected");
                Check(runtime.TransportPeer(good)==peer,"unrelated_missing_seal_test_preserves_exact_peer");
            }
            if(profile=="controller-peer-replay") {
                await SendPeer(trace,parent);await WaitRetired(Oracle.Owners[1]);
                Check(runtime.TransportPeer(good)==null&&runtime.TransportPeer(Oracle.Owners[1])==null,"second_same_correlation_cannot_select_either_seal");
                await SendPeer(Guid.NewGuid().ToString("N"),parent);await WaitRetired(Oracle.Owners[1]);
                Check(runtime.TransportPeer(Oracle.Owners[1])!=null,"duplicate_peer_record_preserves_independent_request");
            }
            Check(runtime.TransportPeer(0)==null&&runtime.TransportPeer(ulong.MaxValue)==null,"unknown_occurrence_cannot_reuse_history");
        } else if(profile is "concurrent" or "middleware-await") {
            var first=client.GetAsync("/receive/wait/0");await Oracle.Started[0].Task.WaitAsync(TimeSpan.FromSeconds(10));
            var second=client.GetAsync("/receive/wait/1");await Oracle.Started[1].Task.WaitAsync(TimeSpan.FromSeconds(10));
            Check(Oracle.Owners.All(id=>id!=0)&&Oracle.Owners.Distinct().Count()==2,"two_distinct_actual_receiving_owners");
            Check(runtime.Snapshot().Count(r=>r.State==ReceiveState.Processing)==2,"two_active_request_occurrences");
            Oracle.Release[1].TrySetResult(true);using(var response=await second)Check((int)response.StatusCode==200,"second_http_completed_first");
            Check(!first.IsCompleted,"first_request_remains_outstanding");Check(runtime.Owning(Oracle.Contexts[0]!)==Oracle.Owners[0],"live_sibling_preserved_after_other_teardown");
            Check(runtime.Owning(Oracle.Contexts[1]!)==0,"retired_context_not_owned");Oracle.Release[0].TrySetResult(true);
            using(var response=await first)Check((int)response.StatusCode==200,"first_http_completed_last");
            Check(Oracle.After.SequenceEqual(Oracle.Owners),"request_identity_survives_real_await_without_box_lineage");
            Check(runtime.Snapshot().Length==2&&runtime.Snapshot().All(r=>r.State==ReceiveState.Completed),"concurrent_actual_parser_lifetimes_complete");
        } else if(profile=="controller-exception") {
            using(var response=await client.GetAsync("/receive/throws"))Check((int)response.StatusCode==500,"actual_controller_exception_http");
            using(var response=await client.GetAsync("/receive/sync/1"))Check((int)response.StatusCode==200,"fresh_http_after_controller_exception");
            Check(runtime.Snapshot().Length==2&&runtime.Snapshot().All(r=>r.State==ReceiveState.Completed),"known_exception_closes_receiving_request_without_gap");
            Check(runtime.Snapshot()[0].Outcome==1&&runtime.Snapshot()[1].Outcome==0,"exception_outcome_is_identity_only_enum");
        } else if(profile is "direct-framework" or "controller-direct") {
            await Oracle.Direct!(Synthetic());Check(Oracle.SyncCalls==1&&Oracle.Deliveries==1,"same_real_framework_object_executed_without_network");
            Check(Oracle.Owners[0]==0&&runtime.Snapshot().Length==0,"direct_framework_and_mutable_context_cannot_create_owner");
            using(var response=await client.GetAsync("/receive/sync/1"))Check((int)response.StatusCode==200,"fresh_real_sibling_http");
            Check(Oracle.Owners[1]!=0&&runtime.Snapshot().Length==1,"direct_negative_preserves_genuine_receiving_request");
        } else {
            int count=profile=="capacity"?3:1;
            for(int index=0;index<count;index++)using(var response=await client.GetAsync("/receive/sync/0"))Check((int)response.StatusCode==(Oracle.Retry?503:200),"actual_http_completed_"+index);
            var rows=runtime.Snapshot();
            if(unavailable)Check(Oracle.Owners[0]==0&&rows.Length==0,"unsupported_native_origin_has_no_authority");
            else if(profile=="capacity")Check(rows.Length==2&&rows.All(r=>r.State==ReceiveState.Completed)&&Oracle.Owners[0]==0,"bounded_capacity_preserves_prior_receiving_occurrences");
            else {
                Check((Oracle.Owners[0]!=0)!=Oracle.SpoofContext&&rows.Length==1&&rows[0].State==ReceiveState.Completed,"real_accepted_parser_request_complete");
                if(Oracle.SpoofContext)Check(Oracle.ActualRequest[0]!=0&&Oracle.Owners[0]==0,"mutable_controller_context_does_not_choose_native_request");
                Check(runtime.Owning(Oracle.Contexts[0]!)==0,"logical_teardown_removes_owning_context");
                if(profile=="stolen-features") {await Oracle.Stolen!();Check(Oracle.Deliveries==2&&Oracle.DirectOwner==0,"same_actual_features_replayed_without_parser_have_no_owner");
                    Check(runtime.Snapshot().Length==1&&runtime.Snapshot()[0].State==ReceiveState.Completed,"retired_occurrence_not_revived_by_feature_replay");}
                if(profile=="copied-socket") {
                    var copied=Synthetic();copied.Set(Oracle.Features[0]!.Get<IConnectionSocketFeature>());
                    await Oracle.Direct!(copied);
                    Check(Oracle.DirectOwner==0&&Oracle.SyncCalls==2,"copied_live_socket_feature_does_not_certify_parser_delivery");
                    Check(runtime.Snapshot().Length==1,"copied_socket_does_not_create_request_occurrence");
                }
                if(profile is "fake-diagnostics" or "controller-fake-diagnostics") {
                    int starts=Oracle.DiagnosticStarts,stops=Oracle.DiagnosticStops;
                    using(var forged=new DiagnosticListener("Microsoft.AspNetCore")) {var payload=new {HttpContext=Oracle.Contexts[0],ActionDescriptor=new {MethodInfo=typeof(ReceiveController).GetMethod("Sync")}};
                        forged.Write("Microsoft.AspNetCore.Mvc.BeforeAction",payload);forged.Write("Microsoft.AspNetCore.Mvc.AfterAction",payload);}
                    Check(Oracle.DiagnosticStarts==starts+1&&Oracle.DiagnosticStops==stops+1,"actual_method_context_shaped_diagnostic_pair_is_forgeable");
                    Check(runtime.Snapshot().Length==1&&runtime.Owning(Oracle.Contexts[0]!)==0,"forged_diagnostics_cannot_create_receiving_occurrence");
                }
                if(profile is "short-circuit" or "controller-short-circuit") {using(var response=await client.GetAsync("/receive/skip"))Check((int)response.StatusCode==409,"filter_short_circuit_http");
                    Check(Oracle.SkippedCalls==0&&Oracle.DiagnosticStarts==2&&Oracle.DiagnosticStops==2,"invoker_pair_is_not_actual_controller_body");
                    Check(runtime.Snapshot().Length==2&&runtime.Snapshot().All(r=>r.State==ReceiveState.Completed),"receiving_request_is_independent_of_controller_execution");}
                Oracle.SpoofContext=false;
                using(var response=await client.GetAsync("/receive/sync/1"))Check((int)response.StatusCode==200,"fresh_reused_connection_request_http");var final=runtime.Snapshot();
                Check(final.Length==(profile is "short-circuit" or "controller-short-circuit"?3:2)&&final.All(r=>r.State==ReceiveState.Completed),"fresh_request_after_negative_keeps_completed_lifetimes");
                Check(final.Select(r=>r.Request).Distinct().Count()==final.Length,"opaque_request_occurrences_never_reused");
                Check(final.Select(r=>r.Connection).Distinct().Count()==1&&final.Select(r=>r.Ordinal).SequenceEqual(Enumerable.Range(1,final.Length).Select(i=>(uint)i)),"http1_keepalive_exact_connection_ordinals");
            }
        }
        var occurrences=runtime.MethodOccurrences(new HashSet<uint>{2,4,5});
        if(profile.StartsWith("controller-peer-",StringComparison.Ordinal)) {
            // Managed Dispose completion and socket EOF can precede the native
            // parser's actual STOP callback. Wait for that producer's records,
            // never treat elapsed time or the managed seal as method evidence.
            var nativeFence=Stopwatch.StartNew();
            while(occurrences.Length<Oracle.SyncCalls&&authority.Live()&&nativeFence.Elapsed<TimeSpan.FromSeconds(10)) {
                await Task.Delay(5);occurrences=runtime.MethodOccurrences(new HashSet<uint>{2,4,5});
            }
        }
        if(profile.StartsWith("controller-",StringComparison.Ordinal)) {
            int expected=profile.StartsWith("controller-response-",StringComparison.Ordinal)?0:profile.StartsWith("controller-peer-",StringComparison.Ordinal)?Oracle.SyncCalls:
                profile=="controller-direct"?1:profile=="controller-middleware-await"?0:2;
            Check(occurrences.Length==expected,"exact_receiving_request_to_actual_sync_method_pairs");
            Check(occurrences.All(row=>row.Target==2||profile=="controller-exception"&&row.Target==5)&&Oracle.SkippedCalls==0,"short_circuit_never_creates_controller_method_pair");
            if(profile=="controller-exception")Check(occurrences.SingleOrDefault(row=>row.Target==5).Outcome==1,"actual_throwing_method_stop_proves_execution_not_success");
            if(expected>0)Check(occurrences.Select(row=>row.Request).Order().SequenceEqual(
                (profile.StartsWith("controller-peer-",StringComparison.Ordinal)?Oracle.SyncRequests:Oracle.ActualRequest.Where(id=>id!=0)).Order()),"controller_native_owner_matches_actual_request_body_oracle");
            if(profile=="controller-direct")Check(authority.OwnerRecords().Count(r=>r.Event.Target==2&&r.Event.Phase==1&&r.Root==0)==1,"unrelated_real_controller_invocation_has_no_receiving_owner");
            if(profile=="controller-middleware-await")Check(authority.OwnerRecords().Where(r=>r.Event.Target==2).All(r=>r.Root==0),"async_middleware_profile_stays_unverified_without_native_parent");
        } else Check(occurrences.Length==0,"pure_callsite_profile_has_no_controller_witness");
        await host.StopAsync();if(!unavailable||profile=="missing-parser")Check(authority.Live(),"native_callsite_lane_alive");runtime.Dispose();
        Check(runtime.Snapshot().All(r=>r.State==ReceiveState.Invalid),"producer_dispose_retires_all_authority");Check(runtime.Owning(new DefaultHttpContext())==0,"foreign_context_never_has_owner");
        Emit(new {state=failed==0?"PASS":"FAIL",profile,passed,failed,failures,methodOccurrences=occurrences.Length,native=authority.Status(),scope="LOCAL_HTTP1_ACCEPTED_PARSER_REQUEST_SPIKE",confirmedClaims=0,wrongConfirmed=0});return failed==0?0:1;
    }
}
