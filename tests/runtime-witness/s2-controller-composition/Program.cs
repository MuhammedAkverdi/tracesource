using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Trace.ReceivingRequestSpike;
using Trace.RuntimeWitness.ControllerComposition;

public static class CompositionBody
{
    internal static ReceivingRequestRuntime Receiver=null!;
    internal static readonly List<ulong> Requests=[];
    internal static int Calls,Skipped;
    internal static int EntryCalls;
    public static void Enter(){EntryCalls++;}
    internal static bool ReplaceContext;
    internal static bool MethodReplacementObserved;
    public static bool Nest;
    public static bool ForeignContinuation;
    public static Action? ManualContinuation;
    public static readonly TaskCompletionSource<bool> ManualStarted=new(TaskCreationOptions.RunContinuationsAsynchronously);
    public static Task<IActionResult>? Detached;
    public static void StoreManual(Action continuation) {ManualContinuation=continuation;ManualStarted.TrySetResult(true);}
    internal static readonly TaskCompletionSource<bool> Started=new(TaskCreationOptions.RunContinuationsAsynchronously),Release=new(TaskCreationOptions.RunContinuationsAsynchronously);
    public static void Record(HttpContext context){Calls++;Requests.Add(Receiver.Owning(context));}
    public static void Skip(){Skipped++;}
    public static void Replace(HttpContext context){if(ReplaceContext) {
        context.Request.Headers["traceparent"]="00-11111111111111111111111111111111-2222222222222222-01";
        context.Request.Method="POST";MethodReplacementObserved=context.Request.Method=="POST";
    }}
    public static async Task Wait(){Started.TrySetResult(true);await Release.Task;}
}
public sealed class CompositionSkip:IActionFilter
{
    public void OnActionExecuting(ActionExecutingContext context)=>context.Result=new StatusCodeResult(409);
    public void OnActionExecuted(ActionExecutedContext context) { }
}
sealed class FixtureBrowserRoot(BrowserRequestIdentity identity):ITrustedBrowserRequest
{
    public BrowserRequestIdentity Identity {get;set;}=identity;
    public RootAuthority Authority {get;set;}=RootAuthority.OwnedFixture;
    internal RootState State=RootState.Pending;
    internal bool MutateOnRead;
    public RootState Read(){if(MutateOnRead)Identity=Identity with {Generation=Identity.Generation+1};return State;}
}
sealed class MissingMethodSource(IControllerSourceLease inner,MethodInfo missing):IControllerSourceLease
{
    public bool Live=>inner.Live;
    public ControllerSourceSubject? Subject(MethodInfo method)=>method.Module==missing.Module&&method.MetadataToken==missing.MetadataToken?
        null:inner.Subject(method);
}
sealed class CompositionServer(IServer inner,ReceivingRequestRuntime receiver):IServer
{
    internal static Func<Task>? Direct;
    public IFeatureCollection Features=>inner.Features;
    public Task StartAsync<T>(IHttpApplication<T> application,CancellationToken token) where T:notnull {
        var wrapped=receiver.Wrap(application);
        Direct=async()=> {
            var features=new FeatureCollection();
            features.Set<IHttpRequestFeature>(new HttpRequestFeature {Method="GET",Path="/composition/sync",Protocol="HTTP/1.1"});
            features.Set<IHttpResponseFeature>(new HttpResponseFeature());features.Set<IHttpResponseBodyFeature>(new StreamResponseBodyFeature(Stream.Null));
            var context=wrapped.CreateContext(features);
            try {await wrapped.ProcessRequestAsync(context);}finally {wrapped.DisposeContext(context,null);}
        };
        return inner.StartAsync(wrapped,token);
    }
    public Task StopAsync(CancellationToken token)=>inner.StopAsync(token);
    public void Dispose()=>inner.Dispose();
}
static class Program
{
    static readonly Guid Session=Guid.NewGuid(),Epoch=Guid.NewGuid();
    static int passed,failed,fixtureConfirmed,wrong;static readonly List<string> failures=[];
    static IControllerSourceLease fixtureSource=null!;
    const string Source="""
using System;
using System.Threading.Tasks;
using System.Runtime.CompilerServices;
using Microsoft.AspNetCore.Mvc;
[Route("composition")]
public sealed class OwnedController:ControllerBase {
    public static bool AsyncHelper,AsyncFault,AsyncManual;
    [HttpGet("sync")][MethodImpl(MethodImplOptions.NoInlining)]
    public IActionResult Sync(){CompositionBody.Record(HttpContext);CompositionBody.Replace(HttpContext);if(CompositionBody.Nest)Skipped();if(CompositionBody.ForeignContinuation)CompositionBody.ManualContinuation();return Ok();}
    [HttpGet("skip")][ServiceFilter(typeof(CompositionSkip))][MethodImpl(MethodImplOptions.NoInlining)]
    public IActionResult Skipped(){CompositionBody.Skip();return Ok();}
    [HttpGet("throws")][MethodImpl(MethodImplOptions.NoInlining)]
    public IActionResult Throws(){CompositionBody.Record(HttpContext);throw new InvalidOperationException();}
    [HttpGet("wait")][MethodImpl(MethodImplOptions.NoInlining)]
    public async Task<IActionResult> Wait(){CompositionBody.Record(HttpContext);await CompositionBody.Wait();if(AsyncManual)await new CompositionManualAwaiter();if(AsyncHelper)await Index();if(AsyncFault)throw new InvalidOperationException();return Ok();}
    [HttpGet("index")][MethodImpl(MethodImplOptions.NoInlining)]
    public async Task<IActionResult> Index(){await Task.Yield();return Ok();}
    [HttpGet("value-task")][MethodImpl(MethodImplOptions.NoInlining)]
    public ValueTask<IActionResult> ValueTaskAction(){CompositionBody.Record(HttpContext);return new ValueTask<IActionResult>(Result());}
    static async Task<IActionResult> Result(){await CompositionBody.Wait();return new OkResult();}
}
public readonly struct CompositionManualAwaiter:ICriticalNotifyCompletion {
    public CompositionManualAwaiter GetAwaiter()=>this;
    public bool IsCompleted=>false;
    public void GetResult() { }
    public void OnCompleted(Action continuation)=>UnsafeOnCompleted(continuation);
    public void UnsafeOnCompleted(Action continuation)=>CompositionBody.StoreManual(continuation);
}
""";
    // The controlled executable depends only on framework assemblies. Host
    // oracles enter through delegates; the already loaded test host is not an
    // application dependency or an exception to the preloaded-module refusal.
    static readonly string EntrySource=Source.Replace("CompositionBody.","CompositionShim.",StringComparison.Ordinal)+"\n"+"""
public static class CompositionShim {
    public static bool Nest;
    public static bool ForeignContinuation;
    public static System.Action ManualContinuation;
    public static System.Action<System.Action> StoreManual;
    public static System.Action<Microsoft.AspNetCore.Http.HttpContext> Record,Replace;
    public static System.Action Skip,Enter;
    public static System.Func<System.Threading.Tasks.Task> Wait;
}
public sealed class CompositionSkip:Microsoft.AspNetCore.Mvc.Filters.IActionFilter {
    public void OnActionExecuting(Microsoft.AspNetCore.Mvc.Filters.ActionExecutingContext context){context.Result=new Microsoft.AspNetCore.Mvc.StatusCodeResult(409);}
    public void OnActionExecuted(Microsoft.AspNetCore.Mvc.Filters.ActionExecutedContext context){}
}
public static class OwnedEntry { public static int Main(){CompositionShim.Enter();return 0;} }
""";
    static void Check(bool condition,string code){if(condition)passed++;else {failed++;failures.Add(code);}}
    static void Emit(object value)=>Console.WriteLine(JsonSerializer.Serialize(value));
    // These records test rejection at the native-window reader boundary only;
    // they are never admitted as a request, source lease or controller claim.
    static void InlineCompletionBoundaryTests()
    {
        var window = new NativeParserAuthority.CompletionWindow {
            Invocation=3, Root=100, Box=200, Sequence=40, Epoch=1, Thread=7, UnwindInvocation=1
        };
        NativeParserAuthority.AsyncRecord[] Pair(ulong id,ulong parent,uint target,ulong begin,ulong end) => [
            new() {Root=100,Box=200,Relation=1,Epoch=1,Event=new() {Id=id,Parent=parent,Target=target,Thread=7,Phase=1,Sequence=begin}},
            new() {Root=100,Box=200,Relation=1,Epoch=1,Event=new() {Id=id,Parent=parent,Target=target,Thread=7,Phase=2,Sequence=end}}
        ];
        var completion=Pair(3,2,10,30,50);
        var body=Pair(2,1,11,20,60);
        var boundary=Pair(1,0,7,10,70);
        bool Closed(NativeParserAuthority.AsyncRecord[] c,NativeParserAuthority.AsyncRecord[] b,
            NativeParserAuthority.AsyncRecord[] d) => ReceivingAsyncProof.InlineTailClosed(window,c,b,d);
        Check(Closed(completion,body,boundary),"inline_completion_with_successful_exact_unwind_boundary");
        foreach(var subject in new[]{"completion","body"}) {
            var c=completion.ToArray();var b=body.ToArray();
            var records=subject=="completion"?c:b;
            records[1].Event.Sequence=80;
            Check(!Closed(c,b,boundary),"late_"+subject+"_stop_after_native_unwind_boundary_rejected");
        }
        var exceptional=completion.ToArray();exceptional[1].Event.Outcome=1;
        Check(!Closed(exceptional,body,boundary),"exceptional_TrySetResult_exit_is_not_successful_completion");
        var late=completion.ToArray();late[0].Event.Sequence=41;
        Check(!Closed(late,body,boundary),"TrySetResult_entry_after_application_window_rejected");
        var unfinished=completion.Take(1).ToArray();
        Check(!Closed(unfinished,body,boundary),"TrySetResult_entry_without_successful_exit_rejected");
        var inverted=completion.ToArray();inverted[1].Event.Sequence=61;
        Check(!Closed(inverted,body,boundary),"TrySetResult_exit_after_MoveNext_stop_rejected");
        foreach(var mutation in new[]{"root","box","thread","epoch","exception","missing"}) {
            var changed=boundary.ToArray();
            if(mutation=="root")changed[1].Root++;
            if(mutation=="box")changed[1].Box++;
            if(mutation=="thread")changed[1].Event.Thread++;
            if(mutation=="epoch")changed[1].Epoch++;
            if(mutation=="exception")changed[1].Event.Outcome=1;
            if(mutation=="missing")changed=changed.Take(1).ToArray();
            Check(!Closed(completion,body,changed),"unwind_boundary_"+mutation+"_rejected");
        }
        Check(Closed(completion,body,boundary),"negative_unwind_records_preserve_exact_positive");
    }
    static MethodInfo[] Targets(ControllerSourceLease lease)=>new[]{NativeParserAuthority.Parser}.Concat(
        new[]{"Sync","Skipped","Throws","Wait","ValueTaskAction","Index"}.Select(name=>lease.Assembly.GetType("OwnedController")!.GetMethod(name)!)).ToArray();
    static MethodInfo Move(MethodInfo method)=>method.GetCustomAttribute<AsyncStateMachineAttribute>()!.StateMachineType.GetMethod("MoveNext",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance)!;
    static MethodInfo[] AsyncTargets(MethodInfo[] methods)=>methods.Concat(new[]{ReceivingAsyncProof.Builder})
        .Concat(ReceivingAsyncProof.Dispatchers).Concat(new[]{ReceivingAsyncProof.Completion,Move(methods[4]),Move(methods[6])}).ToArray();
    static FixtureBrowserRoot Root()=>new(new(Session,Guid.NewGuid(),Guid.NewGuid(),Guid.NewGuid(),Guid.NewGuid(),Guid.NewGuid(),1,
        Guid.NewGuid(),1,0,Epoch,Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant(),Convert.ToHexString(RandomNumberGenerator.GetBytes(8)).ToLowerInvariant()));
    static async Task<int> Main(string[] args)
    {
        try {return args[0]=="--fixture"?await Fixture(args[1],args[2],args[3]):await Parent(args[0],args[1]);}
        catch(Exception e){Emit(new {state="FAIL",passed,failed=failed+1,failures,error=e.GetType().Name});return 1;}
    }
    static async Task<int> Parent(string native,string output)
    {
        InlineCompletionBoundaryTests();
        using var build=ControllerBuildOutput.CompileOwnedFixture(Source);
        string image=Path.Combine(output,"controller.dll"),pdb=Path.Combine(output,"controller.pdb");
        File.WriteAllBytes(image,build.Image);File.WriteAllBytes(pdb,build.Symbols);
        using var source=build.LoadPinned(image,pdb);var methods=Targets(source);
        using var entryBuild=ControllerBuildOutput.CompileOwnedFixture(EntrySource,Microsoft.CodeAnalysis.OutputKind.ConsoleApplication);
        string entryImage=Path.Combine(output,"entry-controller.dll"),entryPdb=Path.Combine(output,"entry-controller.pdb");
        File.WriteAllBytes(entryImage,entryBuild.Image);File.WriteAllBytes(entryPdb,entryBuild.Symbols);
        using var entrySource=entryBuild.LoadPinned(entryImage,entryPdb);var entryMethods=Targets(entrySource);
        using var nativePin=new FileStream(native,FileMode.Open,FileAccess.Read,FileShare.Read);
        string nativeHash=Convert.ToHexString(SHA256.HashData(nativePin)).ToLowerInvariant();
        var profiles=new List<object>();
        foreach(var profile in new[]{"clean","missing-nested-source","header-replace","short-circuit","exception","async-middleware","async-action","value-task","direct-framework",
            "transport-replay","foreign-process","missing-root","root-replay","late-revoke","source-close","build-close","source-alias","pdb-alias","identity-mutation","product-capability","capacity","concurrent","swapped-method-map","module-alias","mutating-reader","endpoint-spoof","receiver-capacity","invalid-scope-recovery","terminal-root","fresh-clean",
            "disk-clean","disk-source-close","disk-build-close","disk-product-capability",
            "entry-clean","entry-source-close","entry-build-close","entry-product-capability","entry-async-action","entry-short-circuit","entry-replay","entry-dependency-close",
            "native-async","native-helper","native-fault","native-source-close","native-no-body","native-no-task",
            "native-manual","native-foreign","native-second-action","native-after-window"}) {
            if(Environment.GetEnvironmentVariable("TRACE_COMPOSITION_PROFILES") is {Length:>0} selectedProfiles&&!selectedProfiles.Split(',').Contains(profile))continue;
            var start=new ProcessStartInfo(Environment.GetEnvironmentVariable("DOTNET_HOST_PATH")??"dotnet") {UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
            foreach(var value in new[]{typeof(Program).Assembly.Location,"--fixture",profile,native,output})start.ArgumentList.Add(value);
            foreach(var key in new[]{"DOTNET_STARTUP_HOOKS","CORECLR_PROFILER_PATH","COR_ENABLE_PROFILING","TRACE_RW_SPIKE_ASYNC_TARGETS","TRACE_RW_SPIKE_ASYNC_TASK_TARGETS","TRACE_RW_SPIKE_ASYNC_GC","TRACE_RW_SPIKE_ASYNC_CALLSITE","TRACE_RW_SPIKE_CALLSITE_ONLY"})start.Environment.Remove(key);
            start.Environment["CORECLR_ENABLE_PROFILING"]="1";start.Environment["CORECLR_PROFILER"]="{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";start.Environment["CORECLR_PROFILER_PATH_64"]=native;
            var launch=profile.StartsWith("native-",StringComparison.Ordinal)?AsyncTargets(methods):profile.StartsWith("entry-",StringComparison.Ordinal)?entryMethods:methods;
            if(profile=="native-no-body")launch=launch.Take(11).ToArray();
            start.Environment["TRACE_RW_SPIKE_TARGETS"]=string.Join(",",launch.Select(m=>m.Module.ModuleVersionId.ToString("D")+":"+m.MetadataToken.ToString("x8")));
            if(profile.StartsWith("native-",StringComparison.Ordinal)) {
                start.Environment["TRACE_RW_SPIKE_ASYNC_TARGETS"]="8,9,10";
                start.Environment["TRACE_RW_SPIKE_ASYNC_GC"]="full";
                start.Environment["TRACE_RW_SPIKE_ASYNC_CALLSITE"]="1";
                if(profile!="native-no-task")start.Environment["TRACE_RW_SPIKE_ASYNC_TASK_TARGETS"]="11,5,7";
            }
            start.Environment["TRACE_RW_SPIKE_CALLSITE"]="1";start.Environment["TRACE_RW_SPIKE_CALLSITE_EXACT"]="1";start.Environment["TRACE_RW_SPIKE_REQUEST_TARGET"]="1";
            start.Environment["COMPlus_ReadyToRun"]="0";start.Environment["COMPlus_TieredCompilation"]="0";start.Environment["DOTNET_MODIFIABLE_ASSEMBLIES"]="";
            using var child=Process.Start(start)!;var stdout=child.StandardOutput.ReadToEndAsync();var stderr=child.StandardError.ReadToEndAsync();
            try {await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(60));}catch {child.Kill(true);await child.WaitForExitAsync();throw;}
            using var doc=JsonDocument.Parse(await stdout);await stderr;var row=doc.RootElement;
            File.WriteAllText(Path.Combine(output,"profile-"+profile+".json"),row.GetRawText(),new UTF8Encoding(false));
            Check(child.ExitCode==0&&row.GetProperty("state").GetString()=="PASS","profile_"+profile);
            int cp=row.GetProperty("passed").GetInt32(),cf=row.GetProperty("failed").GetInt32();passed+=cp;failed+=cf;
            if(cf>0)foreach(var code in row.GetProperty("failures").EnumerateArray())failures.Add(profile+":"+code.GetString());
            if(row.TryGetProperty("error",out var error))failures.Add(profile+":"+error.GetString());
            int confirmed=row.TryGetProperty("fixtureConfirmed",out var fc)?fc.GetInt32():0;fixtureConfirmed+=confirmed;
            wrong+=row.TryGetProperty("wrongConfirmed",out var wc)?wc.GetInt32():0;
            profiles.Add(new {profile,exit=child.ExitCode,passed=cp,failed=cf,fixtureConfirmed=confirmed});
        }
        nativePin.Position=0;Check(Convert.ToHexString(SHA256.HashData(nativePin)).ToLowerInvariant()==nativeHash,"native_pin_intact");
        Emit(new {state=failed==0&&wrong==0?"PASS":"FAIL",passed,failed,failures,profiles,fixtureConfirmed,wrongConfirmed=wrong,
            scope="OWNED_FIXTURE_K1_COMPOSITION",productCapability="DISABLED",confirmedClaims=0,nativeHash});return failed==0&&wrong==0?0:1;
    }
    static async Task<IHost> Host(ReceivingRequestRuntime receiver,ControllerSourceLease source,string profile)
    {
        var host=Microsoft.Extensions.Hosting.Host.CreateDefaultBuilder().ConfigureLogging(l=>l.ClearProviders()).ConfigureWebHostDefaults(web=>
            web.UseUrls("http://127.0.0.1:0").ConfigureServices(services=> {
                services.AddControllers().AddApplicationPart(source.Assembly);services.AddScoped<CompositionSkip>();
                var entryFilter=source.Assembly.GetType("CompositionSkip");
                if(entryFilter!=null)services.AddScoped(entryFilter);
                services.RemoveAll<IConnectionListenerFactory>();services.AddSingleton(receiver.TransportFactory);
                var descriptor=services.Last(s=>s.ServiceType==typeof(IServer));services.Remove(descriptor);
                services.AddSingleton<IServer>(provider=>new CompositionServer((IServer)(descriptor.ImplementationFactory?.Invoke(provider)??ActivatorUtilities.CreateInstance(provider,descriptor.ImplementationType!)),receiver));
            }).Configure(app=> {
                if(profile=="async-middleware")app.Use(async(context,next)=>{await Task.Delay(5);await next(context);});
                app.UseRouting();
                if(profile is "native-second-action" or "native-after-window")app.Use(async(context,next)=> {
                    if(context.Request.Path!="/composition/wait"){await next(context);return;}
                    var controller=(ControllerBase)Activator.CreateInstance(source.Assembly.GetType("OwnedController")!)!;
                    controller.ControllerContext=new ControllerContext {HttpContext=context};
                    if(profile=="native-after-window") {
                        CompositionBody.Detached=(Task<IActionResult>)Targets(source)[4].Invoke(controller,null)!;
                        context.Response.StatusCode=200;await context.Response.CompleteAsync();return;
                    }
                    await next(context);
                    await (Task<IActionResult>)Targets(source)[6].Invoke(controller,null)!;
                });
                if(profile=="endpoint-spoof")app.Use(async(context,next)=> {
                    var endpoint=context.GetEndpoint()!;
                    context.SetEndpoint(new Endpoint(endpoint.RequestDelegate,new EndpointMetadataCollection(new ControllerActionDescriptor {MethodInfo=Targets(source)[3]}),null));
                    await next(context);
                });
                app.UseEndpoints(e=>e.MapControllers());
            })).Build();await host.StartAsync();return host;
    }
    static async Task Send(HttpClient client,FixtureBrowserRoot root,string path="sync",int status=200)
    {
        using var request=new HttpRequestMessage(HttpMethod.Get,"/composition/"+path);
        request.Headers.Add("traceparent",$"00-{root.Identity.Trace}-{root.Identity.Parent}-01");
        using var response=await client.SendAsync(request);Check((int)response.StatusCode==status,"actual_http_status");root.State=RootState.Complete;
    }
    static void Proven(ControllerComposer composer,FixtureBrowserRoot root,MethodInfo method)
    {
        var decision=composer.Read(root);var proof=decision.Proof;fixtureConfirmed+=decision.State=="CONFIRMED"?1:0;
        string text=method.Name=="Wait"?"public async Task<IActionResult> Wait()":method.Name=="Throws"?"public IActionResult Throws()":"public IActionResult Sync()";
        int declaration=Source.IndexOf(text,StringComparison.Ordinal),end=Source.IndexOf('}',declaration)+1;
        int start=Source.LastIndexOf("[HttpGet",declaration,StringComparison.Ordinal);
        bool oracle=proof!=null&&proof.Mvid==method.Module.ModuleVersionId&&proof.MethodToken==method.MetadataToken&&
            proof.SourceHash==Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(method.Module.Assembly.EntryPoint!=null?EntrySource:Source))).ToLowerInvariant()&&proof.SourceDocument=="controller.cs"&&
            proof.SourceStart==start&&proof.SourceLength==end-start&&proof.ReceivingRequest!=0&&CompositionBody.Requests.Contains(proof.ReceivingRequest)&&
            proof.AuthorityScope=="OWNED_FIXTURE_K1_COMPOSITION"&&proof.RequestInstance==root.Identity.RequestInstance&&proof.Session==Session&&proof.ProcessInstance==Epoch&&proof.Invocation!=0&&
            proof.Outcome==(method.Name=="Throws"?1u:0u);
        if(decision.State=="CONFIRMED"&&!oracle)wrong++;
        Check(decision.State=="CONFIRMED"&&oracle,"independent_method_source_request_oracle");
        Check(composer.Read(root)==decision,"repeated_live_read_is_stable");
        if(proof!=null) {
            // The shared application producer closes the same native/request/
            // source join, without gaining root or product authority.
            // Read the true native index from the launch-selected method map.
            var launch=Environment.GetEnvironmentVariable("TRACE_RW_SPIKE_TARGETS")!.Split(',');
            uint index=(uint)Array.IndexOf(launch,method.Module.ModuleVersionId.ToString("D")+":"+method.MetadataToken.ToString("x8"))+1;
            var map=launch.Select((target,i)=>(target,i)).Where(t=>t.target.StartsWith(method.Module.ModuleVersionId.ToString("D")+":",StringComparison.Ordinal))
                .Select(t=>(method:method.Module.ResolveMethod(Convert.ToInt32(t.target.Split(':')[1],16)) as MethodInfo,index:(uint)t.i+1))
                .Where(t=>t.method!=null&&typeof(ControllerBase).IsAssignableFrom(t.method.DeclaringType)).ToDictionary(t=>t.index,t=>t.method!);
            var binding=new ControllerReceivingBinding(CompositionBody.Receiver,fixtureSource,map);
            map.Clear();
            var candidate=binding.Read(proof.ReceivingRequest);
            Check(candidate!=null&&candidate.Invocation.Invocation==proof.Invocation&&candidate.Method==method&&
                candidate.Request.Connection==proof.Connection&&candidate.Request.Ordinal==proof.Ordinal&&
                candidate.Source.Hash==proof.SourceHash,"shared_receiving_binding_native_request_source_oracle");
            Check(binding.Read(ulong.MaxValue)==null,"unknown_receiving_occurrence_rejected");
            Check(CompositionBody.Receiver.HttpMethodFor(proof.ReceivingRequest)=="GET","native_parser_http_method_identity");
            Check(CompositionBody.Receiver.HttpMethodFor(ulong.MaxValue)==null,"unknown_request_has_no_method_identity");
        }
    }
    static async Task<int> Fixture(string profile,string native,string output)
    {
        using var build=ControllerBuildOutput.CompileOwnedFixture(Source);
        bool entryProfile=profile.StartsWith("entry-",StringComparison.Ordinal);
        string image=Path.Combine(output,entryProfile?"entry-controller.dll":"controller.dll"),pdb=Path.Combine(output,entryProfile?"entry-controller.pdb":"controller.pdb");
        if(profile is "source-alias" or "pdb-alias") {
            var bytes=profile=="source-alias"?build.Image:build.Symbols;bytes[^1]^=1;
            string alias=Path.Combine(output,profile+".bin");File.WriteAllBytes(alias,bytes);
            try {using var invalid=build.LoadPinned(profile=="source-alias"?alias:image,profile=="pdb-alias"?alias:pdb);Check(false,"changed_artifact_rejected");}
            catch(InvalidOperationException e){Check(e.Message=="CONTROLLER_SOURCE_ARTIFACT_MISMATCH","changed_artifact_rejected");}
        }
        ControllerSourceClosure? disk=null;
        ControllerRuntimeInput[]? runtime=null;
        if(entryProfile||profile.StartsWith("disk-",StringComparison.Ordinal)) {
            profile=profile[(entryProfile?6:5)..];
            string diskRoot=Path.Combine(output,"disk-sources");Directory.CreateDirectory(diskRoot);
            string file=Path.Combine(diskRoot,"controller.cs");File.WriteAllText(file,entryProfile?EntrySource:Source,new UTF8Encoding(false,true));
            var refs=((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator)
                .Append(typeof(Microsoft.CodeAnalysis.CSharp.CSharpCompilation).Assembly.Location).Append(typeof(Microsoft.CodeAnalysis.Compilation).Assembly.Location)
                .Distinct().Order().Select(p=>new ControllerReferenceInput(p,Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(p))).ToLowerInvariant(),false)).ToArray();
            runtime=refs.Select(r=>new ControllerRuntimeInput(AssemblyName.GetAssemblyName(r.File).Name!,r.File,r.Sha256)).ToArray();
            disk=ControllerSourceClosure.Rebuild(diskRoot,[new("controller.cs",Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file))).ToLowerInvariant())],refs,
                new("TraceOwnedControllerFixture",Microsoft.CodeAnalysis.CSharp.LanguageVersion.CSharp13,Microsoft.CodeAnalysis.OptimizationLevel.Release,false,[],"controller.pdb",
                    entryProfile?Microsoft.CodeAnalysis.OutputKind.ConsoleApplication:Microsoft.CodeAnalysis.OutputKind.DynamicallyLinkedLibrary),image,pdb);
        }
        using var diskBuild=disk;
        using var entry=entryProfile?diskBuild!.LoadEntryPinned(image,pdb,runtime!):null;
        using var source=entry?.LoadedSource??diskBuild?.LoadPinned(image,pdb)??build.LoadPinned(image,pdb);var methods=Targets(source);
        if(entry!=null) {
            Check(source.Assembly.GetReferencedAssemblies().All(a=>a.Name!=typeof(CompositionBody).Assembly.GetName().Name),"entry_has_no_preloaded_private_host_dependency");
            var shim=source.Assembly.GetType("CompositionShim")!;
            shim.GetField("Record")!.SetValue(null,(Action<HttpContext>)CompositionBody.Record);
            shim.GetField("Replace")!.SetValue(null,(Action<HttpContext>)CompositionBody.Replace);
            shim.GetField("Skip")!.SetValue(null,(Action)CompositionBody.Skip);
            shim.GetField("Enter")!.SetValue(null,(Action)CompositionBody.Enter);
            shim.GetField("Wait")!.SetValue(null,(Func<Task>)CompositionBody.Wait);
            Check(entry.Dependencies?.Live==true,"entry_actual_runtime_dependency_closure");
            Check(await entry.RunAsync([])==new ControllerEntryResult("OBSERVED","RW_S2_PINNED_ENTRY_COMPLETED",0),"actual_pinned_main_started");
            Check(CompositionBody.EntryCalls==1,"actual_entry_body_oracle");
            Check(System.Runtime.Loader.AssemblyLoadContext.GetLoadContext(source.Assembly)==System.Runtime.Loader.AssemblyLoadContext.Default,"entry_controller_default_module");
        }
        using var nativeAuthority=new NativeParserAuthority(native);using var logging=LoggerFactory.Create(_=>{});
        using var receiver=new ReceivingRequestRuntime(nativeAuthority,logging,profile=="receiver-capacity"?2:256);CompositionBody.Receiver=receiver;
        var proposed=methods.ToArray();if(profile=="swapped-method-map")(proposed[1],proposed[3])=(proposed[3],proposed[1]);
        fixtureSource=(IControllerSourceLease?)entry??source;
        if(profile=="missing-nested-source") {
            fixtureSource=new MissingMethodSource(fixtureSource,methods[2]);
            CompositionBody.Nest=true;
        }
        using var composer=new ControllerComposer(Session,Epoch,receiver,fixtureSource,proposed,profile=="capacity"?1:256);
        using var host=await Host(receiver,source,profile);
        string address=host.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        using var client=new HttpClient(new SocketsHttpHandler {UseProxy=false,MaxConnectionsPerServer=2}) {BaseAddress=new Uri(address),Timeout=TimeSpan.FromSeconds(20)};
        var root=Root();Check(composer.Read(root).State=="UNVERIFIED","before_send_cannot_confirm");
        CompositionBody.ReplaceContext=profile=="header-replace";
        if(profile.StartsWith("native-",StringComparison.Ordinal)) {
            var controller=source.Assembly.GetType("OwnedController")!;
            controller.GetField("AsyncHelper")!.SetValue(null,profile=="native-helper");
            controller.GetField("AsyncFault")!.SetValue(null,profile=="native-fault");
            controller.GetField("AsyncManual")!.SetValue(null,profile is "native-manual" or "native-foreign");
            var pending=Send(client,root,"wait",profile=="native-fault"?500:200);
            await CompositionBody.Started.Task.WaitAsync(TimeSpan.FromSeconds(10));
            var sibling=Root();await Send(client,sibling);Proven(composer,sibling,methods[1]);
            Check(composer.Read(root).State=="UNVERIFIED","native_pending_task_cannot_borrow_sibling_completion");
            if(profile=="native-after-window") {
                await pending;
                for(int i=0;i<100&&!receiver.Snapshot().Any(r=>r.Request==CompositionBody.Requests[0]&&r.State==ReceiveState.Completed);i++)await Task.Delay(10);
                Check(receiver.Snapshot().Any(r=>r.Request==CompositionBody.Requests[0]&&r.State==ReceiveState.Completed),"detached_action_response_completes_before_task");
            }
            CompositionBody.Release.TrySetResult(true);
            if(profile is "native-manual" or "native-foreign") {
                await CompositionBody.ManualStarted.Task.WaitAsync(TimeSpan.FromSeconds(10));
                if(profile=="native-foreign") {
                    CompositionBody.ForeignContinuation=true;await Send(client,Root());CompositionBody.ForeignContinuation=false;
                } else await Task.Run(()=>CompositionBody.ManualContinuation!());
            }
            await pending;
            if(profile=="native-after-window")await CompositionBody.Detached!.WaitAsync(TimeSpan.FromSeconds(10));
            if(profile=="native-source-close")source.Dispose();
            if(profile is "native-async" or "native-helper")Proven(composer,root,methods[4]);
            else {
                var rejected=composer.Read(root);
                if(rejected.State=="CONFIRMED")wrong++;
                Check(rejected.State=="UNVERIFIED","incomplete_faulted_or_unpinned_async_chain_rejected");
            }
        } else if(profile=="concurrent"||profile=="async-action"||profile=="value-task") {
            if(profile=="value-task")Check(source.Subject(methods[5])==null,"non_async_value_task_source_profile_rejected");
            var pending=Send(client,root,profile=="value-task"?"value-task":"wait");await CompositionBody.Started.Task.WaitAsync(TimeSpan.FromSeconds(10));
            var sibling=Root();await Send(client,sibling);Proven(composer,sibling,methods[1]);
            Check(composer.Read(root).State=="UNVERIFIED","pending_request_cannot_borrow_sibling_invocation");
            CompositionBody.Release.TrySetResult(true);await pending;
            Check(composer.Read(root).State=="UNVERIFIED","async_kickoff_is_not_sync_controller_proof");
            Proven(composer,sibling,methods[1]);
        } else {
            if(profile=="direct-framework") {await CompositionServer.Direct!();Check(CompositionBody.Calls==1&&CompositionBody.Requests[0]==0,"actual_direct_controller_has_no_receiving_owner");
                root.State=RootState.Complete;Check(composer.Read(root).State=="UNVERIFIED","direct_framework_cannot_confirm");}
            await Send(client,root,profile=="short-circuit"?"skip":profile=="exception"?"throws":"sync",profile=="short-circuit"?409:profile=="exception"?500:200);
            if(profile is "short-circuit" or "async-middleware" or "swapped-method-map" or "endpoint-spoof" or "missing-nested-source")Check(composer.Read(root).State=="UNVERIFIED","no_actual_owned_sync_invocation_no_confirmation");
            else if(profile=="exception") {
                Check(composer.Read(root) is {State:"UNVERIFIED",Code:"UNVERIFIED_RW_S2_RECEIVING_REQUEST_FAULT"},"faulted_request_cannot_close_product_completion_fence");
                var received=receiver.Subjects(root.Identity.Trace,root.Identity.Parent).Single();
                Check(received.Request.Outcome==1&&receiver.MethodOccurrences(new HashSet<uint>{4}).Any(p=>p.Request==received.Request.Request&&p.Outcome==1),"actual_throwing_invocation_remains_observed");
            }
            else Proven(composer,root,methods[1]);
            if(profile=="clean") {
                var received=receiver.Subjects(root.Identity.Trace,root.Identity.Parent).Single().Request;
                var peer=receiver.TransportPeer(received.Request);
                Check(peer?.ServerPid==Environment.ProcessId&&peer?.ClientPid==Environment.ProcessId,"actual_parser_request_selects_os_socket_peer");
                Check(peer?.ServerTicks==Process.GetCurrentProcess().StartTime.ToUniversalTime().Ticks,"native_request_os_process_start_matches");
                Check(receiver.TransportPeer(0)==null&&receiver.TransportPeer(ulong.MaxValue)==null,"unknown_request_cannot_select_os_peer");
                Check(receiver.TransportPeer(received.Request)==peer,"same_native_request_peer_revalidated");
            }
            if(profile=="missing-nested-source") {
                var received=receiver.Subjects(root.Identity.Trace,root.Identity.Parent).Single();
                var pairs=receiver.MethodOccurrences(Enumerable.Range(1,methods.Length).Select(i=>(uint)i).ToHashSet()).Where(p=>p.Request==received.Request.Request).ToArray();
                Check(CompositionBody.Calls==1&&CompositionBody.Skipped==1&&pairs.Length==2,"two_actual_native_methods_in_one_receiving_occurrence");
                Check(fixtureSource.Subject(methods[1])!=null&&fixtureSource.Subject(methods[2])==null,"one_executed_method_has_missing_source");
                Check(new ControllerReceivingBinding(receiver,fixtureSource,methods.Select((m,i)=>(m,i)).ToDictionary(x=>(uint)x.i+1,x=>x.m))
                    .Read(received.Request.Request)==null,"source_gap_cannot_erase_invocation_ambiguity");
                CompositionBody.Nest=false;
            }
            if(profile=="short-circuit")Check(CompositionBody.Skipped==0,"filter_does_not_execute_method");
            if(profile=="header-replace")Check(receiver.Subjects(root.Identity.Trace,root.Identity.Parent).Length==1,"application_header_replacement_does_not_choose_parser_identity");
            if(profile=="header-replace")Check(CompositionBody.MethodReplacementObserved&&
                receiver.HttpMethodFor(receiver.Subjects(root.Identity.Trace,root.Identity.Parent).Single().Request.Request)=="GET",
                "application_method_replacement_cannot_replace_native_incoming_method");
            switch(profile) {
                case "replay": Check((await entry!.RunAsync([])).State=="TRACE_STOPPED","entry_main_replay_stops");
                    Check(composer.Read(root).State=="UNVERIFIED","entry_replay_revokes_controller_source");
                    Check(CompositionBody.EntryCalls==1,"entry_replay_never_executes_twice");break;
                case "transport-replay": await Send(client,root);Check(composer.Read(root).State=="TRACE_STOPPED","duplicate_receiving_identity_revokes_old_proof");break;
                case "foreign-process": var foreign=Root();foreign.Identity=foreign.Identity with {ProcessInstance=Guid.NewGuid()};foreign.State=RootState.Complete;
                    Check(composer.Read(foreign).State=="TRACE_STOPPED","foreign_process_rejected");Proven(composer,root,methods[1]);break;
                case "missing-root": root.Authority=RootAuthority.Unavailable;Check(composer.Read(root).State!="CONFIRMED","missing_root_capability_rejected");break;
                case "root-replay": var copy=new FixtureBrowserRoot(root.Identity){State=RootState.Complete};Check(composer.Read(copy).State=="TRACE_STOPPED"&&composer.Read(root).State=="TRACE_STOPPED","copied_root_revokes_original");break;
                case "late-revoke": root.State=RootState.Stopped;Check(composer.Read(root).State=="TRACE_STOPPED","late_root_revoke_rechecked");break;
                case "source-close": source.Dispose();Check(composer.Read(root).State=="UNVERIFIED","closed_source_revokes_proof");break;
                case "build-close": build.Dispose();diskBuild?.Dispose();Check(composer.Read(root).State=="UNVERIFIED","closed_build_revokes_source");break;
                case "dependency-close": entry!.Dependencies!.Dispose();
                    Check(!entry.Live&&composer.Read(root).State=="UNVERIFIED","closed_runtime_dependencies_revoke_controller_proof");
                    Check(source.Live&&nativeAuthority.Live(),"dependency_revocation_preserves_loaded_source_and_native_epoch");
                    Check(composer.Read(root).State=="UNVERIFIED","closed_runtime_dependency_revocation_is_sticky");break;
                case "module-alias": using(var alias=build.LoadPinned(image,pdb))Check(composer.Read(root).State=="UNVERIFIED","second_loaded_same_mvid_revokes_subject");
                    Check(nativeAuthority.Live(),"same_mvid_ambiguity_is_subject_scoped");break;
                case "identity-mutation": root.Identity=root.Identity with {Generation=2};Check(composer.Read(root).State=="TRACE_STOPPED","mutated_root_identity_rejected");break;
                case "mutating-reader": root.MutateOnRead=true;Check(composer.Read(root).State=="UNVERIFIED","root_mutation_during_read_rejected");break;
                case "invalid-scope-recovery": var original=root.Identity;root.Identity=original with {Generation=-1};
                    Check(composer.Read(root).State=="TRACE_STOPPED","invalid_known_root_is_sticky");root.Identity=original;
                    Check(composer.Read(root).State=="TRACE_STOPPED","restored_identity_cannot_resurrect_root");break;
                case "terminal-root": root.State=RootState.Unverified;Check(composer.Read(root).State=="UNVERIFIED","terminal_root_stops_proof");root.State=RootState.Complete;
                    Check(composer.Read(root).State=="UNVERIFIED","terminal_root_cannot_resurrect_proof");break;
                case "receiver-capacity": var retained=Root();await Send(client,retained);Proven(composer,retained,methods[1]);
                    var overflow=Root();await Send(client,overflow);Check(composer.Read(overflow).State=="UNVERIFIED","overflow_request_has_no_receiving_certificate");Proven(composer,root,methods[1]);
                    await Send(client,root);Check(composer.Read(root).State=="TRACE_STOPPED","receiving_overflow_cannot_hide_known_identity_replay");Proven(composer,retained,methods[1]);break;
                case "product-capability": var product=Root();product.Authority=RootAuthority.CertifiedProduct;await Send(client,product);
                    Check(composer.Read(product).State=="UNVERIFIED","spike_cannot_self_certify_product_capability");Proven(composer,root,methods[1]);break;
                case "capacity": var extra=Root();await Send(client,extra);Check(composer.Read(extra).State=="UNVERIFIED","capacity_cannot_evict_prior_root");Proven(composer,root,methods[1]);break;
            }
            if(profile is not ("replay" or "source-close" or "build-close" or "dependency-close" or "capacity" or "async-middleware" or "module-alias" or "swapped-method-map" or "endpoint-spoof" or "receiver-capacity")) {
                var fresh=Root();await Send(client,fresh);Proven(composer,fresh,methods[1]);
            }
        }
        Check(nativeAuthority.Live(),"native_epoch_remains_live");
        if(profile.StartsWith("native-",StringComparison.Ordinal)) {
            // Bounded, opaque native identities only; no context/header/body values.
            var retained=(System.Collections.IEnumerable)typeof(ReceivingRequestRuntime)
                .GetField("retained",BindingFlags.Instance|BindingFlags.NonPublic)!.GetValue(receiver)!;
            object Field(object value,string name)=>value.GetType().GetField(name,BindingFlags.Instance|BindingFlags.NonPublic)!.GetValue(value)!;
            var windows=retained.Cast<object>().Select(r=>new {request=Field(r,"Id"),root=Field(r,"NativeRoot"),completion=Field(r,"CompletionSequence"),outcome=Field(r,"Outcome"),fault=Field(r,"FaultFlags"),
                inline=((NativeParserAuthority.CompletionWindow[])Field(r,"InlineCompletions")).Select(w=>new {w.Invocation,w.Root,w.Box,w.Sequence,w.Epoch,w.Thread})}).ToArray();
            var dispatchers=ReceivingAsyncProof.Dispatchers;
            File.WriteAllText(Path.Combine(output,"native-identity-"+profile+".json"),JsonSerializer.Serialize(new {
                windows,
                dispatch=nativeAuthority.AsyncRecords().Where(r=>r.Event.Phase==1&&dispatchers.Any(m=>nativeAuthority.TargetFor(m)==r.Event.Target))
                    .Select(r=>new {r.Event.Id,valid=nativeAuthority.RuntimeDispatch(r.Event.Id,dispatchers.Single(m=>nativeAuthority.TargetFor(m)==r.Event.Target))}),
                owners=nativeAuthority.OwnerRecords().Select(r=>new {r.Root,r.Relation,r.Lifetime,sequence=r.Event.Sequence,id=r.Event.Id,parent=r.Event.Parent,target=r.Event.Target,phase=r.Event.Phase,outcome=r.Event.Outcome}),
                events=nativeAuthority.AsyncRecords().Select(r=>new {r.Root,r.Box,r.Relation,r.Epoch,sequence=r.Event.Sequence,id=r.Event.Id,parent=r.Event.Parent,target=r.Event.Target,phase=r.Event.Phase,outcome=r.Event.Outcome})
            },new JsonSerializerOptions {IncludeFields=true}),new UTF8Encoding(false));
        }
        receiver.Dispose();Check(composer.Read(root).State!="CONFIRMED","closed_receiver_revokes_live_proof");
        await host.StopAsync();composer.Dispose();Check(composer.Read(Root()).State=="TRACE_STOPPED","closed_composer_epoch");
        Emit(new {state=failed==0&&wrong==0?"PASS":"FAIL",passed,failed,failures,fixtureConfirmed,wrongConfirmed=wrong,
            nativeStatus=nativeAuthority.Status(),scope="OWNED_FIXTURE_K1_COMPOSITION",productCapability="DISABLED",confirmedClaims=0});return failed==0&&wrong==0?0:1;
    }
}
