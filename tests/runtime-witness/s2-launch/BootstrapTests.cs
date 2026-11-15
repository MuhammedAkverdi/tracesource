using System.Reflection;
using System.IO.Pipes;
using System.Runtime.Loader;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;
using Microsoft.CodeAnalysis.Text;
using Trace.RuntimeWitness.ControllerComposition;

static class BootstrapTests
{
    static int sequence;
    static ControllerHostLaunchLease? parentHost;
    static ControllerParentLaunchLease? parentBinding;
    static int earlyPins;
    internal static void ProbeEarlyPins()
    {
        if(string.IsNullOrEmpty(Environment.GetEnvironmentVariable("TRACE_RW_S2_PARENT_PIPE")))return;
        string image=Assembly.GetEntryAssembly()!.Location;
        foreach(string file in new[]{Environment.ProcessPath!,image,Path.ChangeExtension(image,"runtimeconfig.json"),Path.ChangeExtension(image,"deps.json")}) {
            try {using var writer=new FileStream(file,FileMode.Open,FileAccess.Write,FileShare.ReadWrite|FileShare.Delete);}
            catch(IOException){earlyPins++;}
        }
    }
    internal static object ParentStart(bool wrongHostPin=false)
    {
        string name=Environment.GetEnvironmentVariable("TRACE_RW_S2_PARENT_PIPE")??"";
        if(name.Length==0)return new {state="UNVERIFIED",passed=0,earlyPins,confirmedClaims=0};
        int passed=0;void Check(bool value){if(!value)throw new InvalidOperationException("PARENT_PRODUCER_FOCUS_FAILED");passed++;}
        if(parentBinding!=null)throw new InvalidOperationException("PARENT_PRODUCER_REPLAY");
        string image=Assembly.GetEntryAssembly()!.Location;
        ControllerHostFile Pin(string path)=>new(path,Hash(File.ReadAllBytes(path)));
        var files=new[]{Pin(Environment.ProcessPath!),Pin(image),Pin(Path.ChangeExtension(image,"runtimeconfig.json")),Pin(Path.ChangeExtension(image,"deps.json"))};
        var host=new ControllerHostLaunchLease(files[1],files[2],files[3]);
        try {
            Check(earlyPins==4);Check(host.Live);
            if(wrongHostPin) {
                var wrong=files.ToArray();wrong[0]=wrong[0] with {Sha256=new string('0',64)};
                try {using var rejected=new ControllerParentLaunchLease(host,name,wrong);Check(false);}
                catch(InvalidOperationException error){Check(error.Message=="UNVERIFIED_RW_S2_PARENT_LAUNCH_BINDING");}
                Check(host.Live);host.Dispose();
                return new {state="UNVERIFIED",passed,earlyPins,confirmedClaims=0};
            }
            void Refused(string endpoint,ControllerHostFile[] selection) {
                try {using var bad=new ControllerParentLaunchLease(host,endpoint,selection);Check(false);}
                catch(InvalidOperationException error){Check(error.Message=="UNVERIFIED_RW_S2_PARENT_LAUNCH_BINDING");}
            }
            Refused("invalid/endpoint",files);
            for(int i=1;i<4;i++) {
                var wrong=files.ToArray();wrong[i]=wrong[i] with {Sha256=new string('0',64)};Refused(name,wrong);
            }
            var wrongHost=files.ToArray();wrongHost[0]=files[1];Refused(name,wrongHost);
            var borrowed=files.ToArray();borrowed[2]=files[3];Refused(name,borrowed);
            var binding=new ControllerParentLaunchLease(host,name,files);
            Check(binding.Live);Check(binding.State=="OBSERVED");Check(host.Live);
            parentHost=host;parentBinding=binding;
            return new {state="OBSERVED",passed,earlyPins,confirmedClaims=0};
        } catch {host.Dispose();throw;}
    }
    internal static object ParentRead()=>new {live=parentBinding?.Live==true,hostLive=parentHost?.Live==true,confirmedClaims=0};
    internal static object ParentRelease()
    {
        parentBinding?.Dispose();parentHost?.Dispose();return ParentRead();
    }
    static string Hash(byte[] bytes)=>Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    internal static object HostSelection()
    {
        string image=Assembly.GetEntryAssembly()!.Location;
        ControllerHostFile Pin(string path)=>new(path,Hash(File.ReadAllBytes(path)));
        try {
            using var host=new ControllerHostLaunchLease(Pin(image),Pin(Path.ChangeExtension(image,"runtimeconfig.json")),Pin(Path.ChangeExtension(image,"deps.json")));
            return new {state=host.Live?"OBSERVED":"UNVERIFIED",code="HOST_SELECTION",confirmedClaims=0};
        } catch(InvalidOperationException error) when(error.Message.StartsWith("UNVERIFIED_RW_S2_HOST_LAUNCH_",StringComparison.Ordinal)) {
            return new {state="UNVERIFIED",code=error.Message,confirmedClaims=0};
        }
    }
    static (ControllerSourceClosure Build,ControllerEntryLease Entry,string Image) Load(string output,bool runtimeClosure=true)
    {
        var recipe=Recipe(output);var build=recipe.Rebuild();
        try{return (build,runtimeClosure?recipe.Load(build):build.LoadEntryPinned(recipe.Image,recipe.Symbols),recipe.Image);}
        catch{build.Dispose();throw;}
    }
    static ControllerApplicationRecipe Recipe(string output,bool mutateInputs=false,string? applicationText=null,string? imageRoot=null)
    {
        string name="S1BoundEntry"+Interlocked.Increment(ref sequence),root=Path.Combine(output,name);Directory.CreateDirectory(root);
        string text=applicationText??"using System; using System.Threading.Tasks; using Microsoft.AspNetCore.Mvc; public sealed class LoadedController:ControllerBase { public IActionResult Sync(){return Ok();} } public static class Start { public static Func<Task<int>> Wait; public static async Task<int> Main(){return await Wait();} }";
        var utf8=new UTF8Encoding(false,true);byte[] bytes=utf8.GetBytes(text);File.WriteAllBytes(Path.Combine(root,"Entry.cs"),bytes);
        var refs=((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator).Distinct(StringComparer.OrdinalIgnoreCase)
            .Order(StringComparer.Ordinal).Select(p=>new ControllerReferenceInput(p,Hash(File.ReadAllBytes(p)))).ToArray();
        var tree=CSharpSyntaxTree.ParseText(SourceText.From(text,utf8,SourceHashAlgorithm.Sha256),new CSharpParseOptions(LanguageVersion.CSharp12),"Entry.cs");
        var compiler=CSharpCompilation.Create(name,[tree],refs.Select(r=>MetadataReference.CreateFromFile(r.File)),
            new CSharpCompilationOptions(OutputKind.ConsoleApplication,optimizationLevel:OptimizationLevel.Release,deterministic:true));
        string image=Path.Combine(imageRoot??root,name+".dll"),pdb=Path.Combine(imageRoot??root,name+".pdb");
        using(var code=File.Create(image))using(var symbols=File.Create(pdb))
            if(!compiler.Emit(code,symbols,options:new EmitOptions(debugInformationFormat:DebugInformationFormat.PortablePdb,pdbFilePath:name+".pdb")).Success)
                throw new InvalidOperationException("BOOTSTRAP_FOCUS_FAILED");
        var runtime=refs.Select(r=>new ControllerRuntimeInput(AssemblyName.GetAssemblyName(r.File).Name!,r.File,r.Sha256)).ToArray();
        ControllerSourceInput[] sources=[new("Entry.cs",Hash(bytes))];
        var recipe=new ControllerApplicationRecipe(root,sources,refs,
            new(name,LanguageVersion.CSharp12,OptimizationLevel.Release,false,[],Output:OutputKind.ConsoleApplication),image,pdb,runtime);
        if(mutateInputs) {
            sources[0]=sources[0] with {Sha256=new string('0',64)};
            refs[0]=refs[0] with {Sha256=new string('0',64)};
            for(int i=0;i<runtime.Length;i++)runtime[i]=runtime[i] with {Sha256=new string('0',64)};
        }
        return recipe;
    }
    internal static object BootstrapRecipe(string output,string bootstrap)
    {
        const string text="""
            using System; using System.Linq; using System.Reflection; using System.Runtime.CompilerServices;
            using System.Runtime.Loader; using System.Threading.Tasks; using Microsoft.AspNetCore.Builder;
            using Microsoft.AspNetCore.Hosting; using Microsoft.AspNetCore.Mvc; using Microsoft.Extensions.DependencyInjection;
            using Microsoft.Extensions.Hosting; using Microsoft.Extensions.Logging;
            [Route("loaded")] public sealed class LoadedController:ControllerBase {
                public static int Calls,Skipped,AsyncCalls;
                [HttpGet("sync")][HttpPost("sync")][MethodImpl(MethodImplOptions.NoInlining)] public IActionResult Sync(){Calls++;RootProbe.Record(HttpContext);Response.ContentType="text/plain";Response.ContentLength=0;return Ok();}
                [HttpGet("skip")][ServiceFilter(typeof(LoadedSkip))][MethodImpl(MethodImplOptions.NoInlining)] public IActionResult Skip(){Skipped++;return Ok();}
                [HttpGet("async")][MethodImpl(MethodImplOptions.NoInlining)] public async Task<IActionResult> Async(){AsyncCalls++;RootProbe.Record(HttpContext);await Task.Delay(5);return Ok();}
            }
            public sealed class LoadedSkip:Microsoft.AspNetCore.Mvc.Filters.IActionFilter {
                public void OnActionExecuting(Microsoft.AspNetCore.Mvc.Filters.ActionExecutingContext context){context.Result=new StatusCodeResult(409);}
                public void OnActionExecuted(Microsoft.AspNetCore.Mvc.Filters.ActionExecutedContext context){}
            }
            // This owned-fixture root is never a browser/product certificate.
            // Only the fixture uses reflection/proxy access; no proof input is
            // added to the production hook or Receiver protocol.
            public class FixtureRoot:System.Reflection.DispatchProxy {
                public object IdentityValue;public string AuthorityValue="OwnedFixture",StateValue="Pending";
                protected override object Invoke(MethodInfo method,object[] arguments)=>method.Name switch {
                    "get_Identity"=>IdentityValue,"get_Authority"=>Enum.Parse(method.ReturnType,AuthorityValue),
                    "Read"=>Enum.Parse(method.ReturnType,StateValue),_=>throw new InvalidOperationException()
                };
            }
            public static class RootProbe {
                const BindingFlags F=BindingFlags.NonPublic|BindingFlags.Static;
                static ulong lastReceiving;
                public static ulong LastReceiving => lastReceiving;
                public static uint FaultFlags {
                    get {
                        var flags=BindingFlags.NonPublic|BindingFlags.Instance;
                        var runtime=Field("runtime");
                        var rows=(System.Collections.IEnumerable)runtime.GetType().GetField("retained",flags).GetValue(runtime);
                        foreach(var row in rows)if((ulong)row.GetType().GetField("Id",flags).GetValue(row)==lastReceiving)
                            return (uint)row.GetType().GetField("FaultFlags",flags).GetValue(row);
                        return 0;
                    }
                }
                public static object Retirement {
                    get {
                        var runtime=Field("runtime");
                        var rows=(System.Collections.IEnumerable)runtime.GetType().GetMethod("Snapshot",BindingFlags.NonPublic|BindingFlags.Instance).Invoke(runtime,null);
                        foreach(var row in rows)if((ulong)Value(row,"Request")==lastReceiving)
                            return new {state=Convert.ToInt32(Value(row,"State")),outcome=(uint)Value(row,"Outcome")};
                        return new {state=-1,outcome=0u};
                    }
                }
                public static bool PeerClosed {
                    get {
                        var flags=BindingFlags.NonPublic|BindingFlags.Instance;
                        var runtime=Field("runtime");
                        var rows=(System.Collections.IEnumerable)runtime.GetType().GetField("retained",flags).GetValue(runtime);
                        foreach(var row in rows)if((ulong)row.GetType().GetField("Id",flags).GetValue(row)==lastReceiving) {
                            var accepted=row.GetType().GetField("Accepted",flags).GetValue(row);
                            var connection=accepted.GetType().GetField("Context",flags).GetValue(accepted);
                            return ((System.Threading.CancellationToken)connection.GetType().GetProperty("ConnectionClosed").GetValue(connection)).IsCancellationRequested;
                        }
                        return false;
                    }
                }
                static Type Host=>AssemblyLoadContext.Default.Assemblies.Single(a=>a.GetName().Name=="TraceRuntimeWitnessS2Hook")
                    .GetType("Trace.RuntimeWitness.Hosting.ReceivingHost");
                static object Field(string name)=>Host.GetField(name,F).GetValue(null);
                static object Value(object value,string name)=>value.GetType().GetProperty(name).GetValue(value);
                public static object DebugAsync() {
                    const BindingFlags flags=BindingFlags.NonPublic|BindingFlags.Instance;
                    object Member(object value,string name)=>value.GetType().GetField(name,flags).GetValue(value);
                    var runtime=Field("runtime");var authority=Field("authority");
                    var rows=((System.Collections.IEnumerable)runtime.GetType().GetField("retained",flags).GetValue(runtime)).Cast<object>()
                        .Where(r=>Member(r,"Action") is MethodInfo m&&m.Name=="Async").ToArray();
                    var roots=rows.Select(r=>(ulong)Member(r,"NativeRoot")).ToArray();
                    var events=((System.Collections.IEnumerable)authority.GetType().GetMethod("AsyncRecords",flags).Invoke(authority,null)).Cast<object>().ToArray();
                    object Event(object row) {
                        var e=Member(row,"Event");
                        return new {root=Member(row,"Root"),sequence=Member(e,"Sequence"),id=Member(e,"Id"),parent=Member(e,"Parent"),
                            target=Member(e,"Target"),phase=Member(e,"Phase"),outcome=Member(e,"Outcome"),relation=Member(row,"Relation")};
                    }
                    var owners=((System.Collections.IEnumerable)authority.GetType().GetMethod("OwnerRecords",flags).Invoke(authority,null)).Cast<object>();
                    var box=typeof(AsyncTaskMethodBuilder<>).GetNestedTypes(BindingFlags.Public|BindingFlags.NonPublic).Single(t=>t.Name.StartsWith("AsyncStateMachineBox`"));
                    var moves=box.GetMethods(BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.DeclaredOnly).Where(m=>m.Name=="MoveNext").OrderBy(m=>m.GetParameters().Length).ToArray();
                    return new {
                        windows=rows.Select(r=>new {request=Member(r,"Id"),root=Member(r,"NativeRoot"),completion=Member(r,"CompletionSequence"),state=Member(r,"State"),outcome=Member(r,"Outcome"),fault=Member(r,"FaultFlags"),
                            inline=((System.Collections.IEnumerable)Member(r,"InlineCompletions")).Cast<object>().Select(w=>new {id=Member(w,"Invocation"),root=Member(w,"Root"),box=Member(w,"Box"),sequence=Member(w,"Sequence"),epoch=Member(w,"Epoch"),thread=Member(w,"Thread")})}),
                        owners=owners.Where(r=>roots.Contains((ulong)Member(r,"Root"))).Select(r=>new {e=Event(r),life=Member(r,"Lifetime")}),
                        events=events.Where(r=>roots.Contains((ulong)Member(r,"Root"))||(uint)Member(Member(r,"Event"),"Target") is 5 or 10).Select(r=>new {e=Event(r),box=Member(r,"Box"),epoch=Member(r,"Epoch")}),
                        dispatch=events.Where(r=>roots.Contains((ulong)Member(r,"Root"))&&(uint)Member(Member(r,"Event"),"Phase")==1&&(uint)Member(Member(r,"Event"),"Target") is 7 or 8)
                            .Select(r=>new {id=Member(Member(r,"Event"),"Id"),valid=authority.GetType().GetMethod("RuntimeDispatch",flags).Invoke(authority,new[]{Member(Member(r,"Event"),"Id"),(object)moves[(uint)Member(Member(r,"Event"),"Target")-7]})})
                    };
                }
                public static void Record(Microsoft.AspNetCore.Http.HttpContext context) {
                    var runtime=Field("runtime");lastReceiving=(ulong)runtime.GetType().GetMethod("Owning",BindingFlags.NonPublic|BindingFlags.Instance).Invoke(runtime,new object[]{context});
                }
                public static async Task<object> Run(string mode,string address) {
                    var application=Field("activeApplication");var flags=BindingFlags.NonPublic|BindingFlags.Instance;
                    var session=(Guid)application.GetType().GetProperty("Session",flags).GetValue(application);
                    var process=(Guid)application.GetType().GetProperty("ProcessInstance",flags).GetValue(application);
                    var contract=Host.Assembly.GetType("Trace.RuntimeWitness.ControllerComposition.ITrustedBrowserRequest");
                    var identityType=Host.Assembly.GetType("Trace.RuntimeWitness.ControllerComposition.BrowserRequestIdentity");
                    string trace=Guid.NewGuid().ToString("N"),parent=Guid.NewGuid().ToString("N").Substring(0,16);
                    object[] values={session,Guid.NewGuid(),Guid.NewGuid(),Guid.NewGuid(),Guid.NewGuid(),Guid.NewGuid(),1L,Guid.NewGuid(),1,0,process,trace,parent};
                    var root=System.Reflection.DispatchProxy.Create(contract,typeof(FixtureRoot));var proxy=(FixtureRoot)root;
                    proxy.IdentityValue=Activator.CreateInstance(identityType,values);
                    if(mode=="certified")proxy.AuthorityValue="CertifiedProduct";
                    object Read(object target)=>Host.GetMethod("ReadController",F).Invoke(null,new object[]{target});
                    object OpenBroker(object identity)=>Host.GetMethod("OpenControllerBrokerRead",F).Invoke(null,new object[]{identity});
                    object ReadBroker(object handle)=>handle==null?null:handle.GetType().GetMethod("Read",BindingFlags.NonPublic|BindingFlags.Instance).Invoke(handle,null);
                    bool brokerPendingNull=OpenBroker(proxy.IdentityValue)==null;
                    string before=(string)Value(Read(root),"State");
                    using var client=new System.Net.Http.HttpClient(new System.Net.Http.SocketsHttpHandler {UseProxy=false});
                    async Task Send() {
                        using var request=new System.Net.Http.HttpRequestMessage(System.Net.Http.HttpMethod.Get,address+"/loaded/"+(mode=="short"?"skip":mode=="async"?"async":"sync"));
                        request.Headers.Add("traceparent","00-"+trace+"-"+parent+"-01");
                        using var response=await client.SendAsync(request);
                    }
                    await Send();ulong observed=lastReceiving;proxy.StateValue="Complete";var baseline=Read(root);
                    var broker=OpenBroker(proxy.IdentityValue);var brokerSubject=ReadBroker(broker);
                    var brokerMethod=typeof(LoadedController).GetMethod(mode=="async"?"Async":"Sync");
                    bool brokerOracle=brokerSubject!=null&&(string)Value(brokerSubject,"State")=="OBSERVED"&&
                        (Guid)Value(brokerSubject,"Mvid")==brokerMethod.Module.ModuleVersionId&&
                        (int)Value(brokerSubject,"MethodToken")==brokerMethod.MetadataToken&&
                        (ulong)Value(Value(brokerSubject,"Destination"),"Request")==observed&&observed!=0&&
                        (int)Value(Value(Value(brokerSubject,"Destination"),"Peer"),"ServerPid")==Environment.ProcessId&&
                        (int)Value(Value(Value(brokerSubject,"Destination"),"Peer"),"ClientPid")==Environment.ProcessId&&
                        (string)Value(Value(brokerSubject,"Source"),"Document")=="Entry.cs"&&
                        object.ReferenceEquals(OpenBroker(proxy.IdentityValue),broker);
                    object destination=Host.GetMethod("ReadControllerDestination",F).Invoke(null,new object[]{proxy.IdentityValue});
                    bool destinationOracle=false;
                    if(destination!=null) {
                        var peer=Value(destination,"Peer");
                        destinationOracle=(Guid)Value(destination,"Session")==session&&(Guid)Value(destination,"ProcessInstance")==process&&
                            (ulong)Value(destination,"Request")==observed&&observed!=0&&
                            (int)Value(peer,"ServerPid")==Environment.ProcessId&&(int)Value(peer,"ClientPid")==Environment.ProcessId;
                    }
                    var mismatch=(object[])values.Clone();mismatch[0]=Guid.NewGuid();
                    bool destinationScopeRejected=Host.GetMethod("ReadControllerDestination",F).Invoke(null,new object[]{Activator.CreateInstance(identityType,mismatch)})==null;
                    mismatch=(object[])values.Clone();mismatch[11]=Guid.NewGuid().ToString("N");
                    destinationScopeRejected&=Host.GetMethod("ReadControllerDestination",F).Invoke(null,new object[]{Activator.CreateInstance(identityType,mismatch)})==null;
                    if(mode=="replay")await Send();
                    if(mode=="revoked")proxy.StateValue="Stopped";
                    if(mode=="mutation") {values[6]=2L;proxy.IdentityValue=Activator.CreateInstance(identityType,values);}
                    if(mode=="mutation")OpenBroker(proxy.IdentityValue);
                    bool brokerCrossScopeNull=true;
                    if(broker!=null) {
                        var cross=(object[])values.Clone();cross[0]=Guid.NewGuid();
                        brokerCrossScopeNull=OpenBroker(Activator.CreateInstance(identityType,cross))==null&&ReadBroker(broker)!=null;
                    }
                    bool brokerAliasNull=true;
                    if(mode=="broker-alias") {
                        var alias=(object[])values.Clone();alias[7]=Guid.NewGuid();
                        brokerAliasNull=OpenBroker(Activator.CreateInstance(identityType,alias))==null&&ReadBroker(broker)==null&&OpenBroker(proxy.IdentityValue)==null;
                    }
                    bool brokerFinalNull=ReadBroker(broker)==null;
                    object final;
                    if(mode=="copy") {
                        var copy=System.Reflection.DispatchProxy.Create(contract,typeof(FixtureRoot));var copied=(FixtureRoot)copy;
                        copied.IdentityValue=proxy.IdentityValue;copied.StateValue="Complete";final=Read(copy);
                    } else final=Read(root);
                    var proof=Value(baseline,"Proof");var method=typeof(LoadedController).GetMethod(mode=="async"?"Async":"Sync");
                    bool oracle=proof!=null&&(Guid)Value(proof,"Mvid")==method.Module.ModuleVersionId&&
                        (int)Value(proof,"MethodToken")==method.MetadataToken&&(ulong)Value(proof,"ReceivingRequest")==observed&&observed!=0&&
                        (string)Value(proof,"AuthorityScope")=="OWNED_FIXTURE_K1_COMPOSITION"&&(string)Value(proof,"SourceDocument")=="Entry.cs";
                    bool destinationFinalNull=Host.GetMethod("ReadControllerDestination",F).Invoke(null,new object[]{proxy.IdentityValue})==null;
                    return new {before,baseline=(string)Value(baseline,"State"),state=(string)Value(final,"State"),code=(string)Value(final,"Code"),oracle,destinationOracle,destinationScopeRejected,destinationFinalNull,
                        brokerPendingNull,brokerOracle,brokerCrossScopeNull,brokerAliasNull,brokerFinalNull,
                        brokerSourceStart=brokerSubject==null?-1:(int)Value(Value(brokerSubject,"Source"),"Start"),
                        brokerSourceLength=brokerSubject==null?0:(int)Value(Value(brokerSubject,"Source"),"Length"),
                        sourceStart=proof==null?-1:(int)Value(proof,"SourceStart"),sourceLength=proof==null?0:(int)Value(proof,"SourceLength"),
                        originalState=(string)Value(Read(root),"State"),confirmedClaims=0};
                }
            }
            public static class Start {
                static int diagnosticWritten;
                public static async Task Main(string[] args) {
                    var builder=WebApplication.CreateBuilder(args);builder.Logging.ClearProviders();
                    builder.Services.AddControllers();builder.Services.AddScoped<LoadedSkip>();var app=builder.Build();app.MapControllers();
                    var diagnostic=builder.Configuration["fixture-error-path"];
                    if(!string.IsNullOrEmpty(diagnostic))app.Use(async(context,next)=> {
                        try {await next();}
                        catch(Exception error) {
                            if(System.Threading.Interlocked.CompareExchange(ref diagnosticWritten,1,0)==0) {
                                string code=error.GetBaseException() switch {
                                    NotSupportedException=>"NOT_SUPPORTED",InvalidOperationException=>"INVALID_OPERATION",
                                    System.IO.IOException=>"IO",NullReferenceException=>"NULL_REFERENCE",
                                    ArgumentException=>"ARGUMENT",TypeLoadException=>"TYPE_LOAD",
                                    MissingMemberException=>"MISSING_MEMBER",OperationCanceledException=>"CANCELLED",
                                    System.Text.Json.JsonException=>"JSON",_=>"OTHER"};
                                var frames=new System.Diagnostics.StackTrace(error.GetBaseException(),false).GetFrames();
                                bool inTrace=frames?.Any(frame=>frame.GetMethod()?.DeclaringType?.Namespace?.StartsWith("Trace.",StringComparison.Ordinal)==true)==true;
                                bool inJson=frames?.Any(frame=>frame.GetMethod()?.DeclaringType?.Namespace?.StartsWith("System.Text.Json",StringComparison.Ordinal)==true)==true;
                                try {System.IO.File.WriteAllText(diagnostic,"{\"code\":\""+code+"\",\"inTrace\":"+(inTrace?"true":"false")+",\"inJson\":"+(inJson?"true":"false")+"}");}catch { }
                            }
                            throw;
                        }
                    });
                    app.MapGet("/loaded-compose",(string mode)=>RootProbe.Run(mode,app.Urls.Single()));
                    app.MapGet("/loaded-debug",()=>RootProbe.DebugAsync());
                    app.MapGet("/rw-product",()=>Microsoft.AspNetCore.Http.Results.Content("<button id='run' style='position:absolute;left:0;top:0;width:150px;height:60px'>run</button><script>window.done=0</script><script src='/rw-product.js'></script>","text/html"));
                    app.MapGet("/rw-product-link",()=>Microsoft.AspNetCore.Http.Results.Content("<a id='run' href='/loaded/sync' style='position:absolute;left:0;top:0;width:150px;height:60px'>run</a><script src='/rw-product-link.js'></script>","text/html"));
                    app.MapGet("/rw-product-link.js",()=>Microsoft.AspNetCore.Http.Results.Content("document.getElementById('run').addEventListener('click', function nativeLinkRoot() {});","application/javascript"));
                    app.MapGet("/rw-product-form",()=>Microsoft.AspNetCore.Http.Results.Content("<form id='form' method='post' action='/loaded/sync'><button id='run' style='position:absolute;left:0;top:0;width:150px;height:60px'>run</button></form><script src='/rw-product-form.js'></script>","text/html"));
                    app.MapGet("/rw-product-form.js",()=>Microsoft.AspNetCore.Http.Results.Content("document.getElementById('form').addEventListener('submit', function nativeFormRoot() {});","application/javascript"));
                    app.MapGet("/rw-product.js",()=>Microsoft.AspNetCore.Http.Results.Content("document.getElementById('run').addEventListener('click', function directRoot() {\n  fetch('/loaded/sync').then(r=>r.text()).then(()=>window.done++);\n});","application/javascript"));
                    app.MapGet("/rw-product-oracle",()=>new { mvid=typeof(LoadedController).Module.ModuleVersionId,
                        token=typeof(LoadedController).GetMethod("Sync").MetadataToken, receiving=RootProbe.LastReceiving, peerClosed=RootProbe.PeerClosed, retirement=RootProbe.Retirement, faultFlags=RootProbe.FaultFlags });
                    app.MapGet("/loaded-stats",()=> {
                        var hook=AssemblyLoadContext.Default.Assemblies.Single(a=>a.GetName().Name=="TraceRuntimeWitnessS2Hook");
                        var host=hook.GetType("Trace.RuntimeWitness.Hosting.ReceivingHost");
                        var read=host.GetMethod("ReadApplication",BindingFlags.Static|BindingFlags.NonPublic).Invoke(null,null);
                        return new {pid=Environment.ProcessId,calls=LoadedController.Calls,skipped=LoadedController.Skipped,asyncCalls=LoadedController.AsyncCalls,identity=app.Environment.ApplicationName==typeof(Start).Assembly.GetName().Name,
                            entryIsBootstrap=Assembly.GetEntryAssembly()!=typeof(Start).Assembly,application=read};
                    });
                    await app.RunAsync();
                }
            }
            """;
        var recipe=Recipe(output,applicationText:text,imageRoot:Path.GetDirectoryName(bootstrap));
        // Preserve the exact recipe selected by the host. JSON is build input,
        // not a receipt; the actual S2 hook independently rebuilds these bytes.
        var flags=BindingFlags.Instance|BindingFlags.NonPublic;
        var manifest=new ControllerApplicationRecipeInput.Manifest(recipe.Root,
            (ControllerSourceInput[])typeof(ControllerApplicationRecipe).GetField("sources",flags)!.GetValue(recipe)!,
            (ControllerReferenceInput[])typeof(ControllerApplicationRecipe).GetField("references",flags)!.GetValue(recipe)!,
            (ControllerCompilerProfile)typeof(ControllerApplicationRecipe).GetField("profile",flags)!.GetValue(recipe)!,recipe.Image,recipe.Symbols,
            (ControllerRuntimeInput[])typeof(ControllerApplicationRecipe).GetField("runtime",flags)!.GetValue(recipe)!);
        string file=Path.Combine(recipe.Root,"recipe.json");File.WriteAllText(file,System.Text.Json.JsonSerializer.Serialize(manifest));
        var boot=Assembly.LoadFrom(bootstrap).GetType("Program")!.GetMethod("LaunchTarget",BindingFlags.Public|BindingFlags.Static)!;
        var controller=Assembly.LoadFile(recipe.Image).GetType("LoadedController")!;
        var targets=new[]{boot}.Concat(new[]{"Sync","Skip","Async"}.Select(name=>controller.GetMethod(name)!)).ToArray();
        var kickoff=controller.GetMethod("Async")!;
        var expanded=targets.Concat(new[]{Trace.ReceivingRequestSpike.ReceivingAsyncProof.Builder})
            .Concat(Trace.ReceivingRequestSpike.ReceivingAsyncProof.Dispatchers).Concat(new[]{Trace.ReceivingRequestSpike.ReceivingAsyncProof.Completion,
                kickoff.GetCustomAttribute<AsyncStateMachineAttribute>()!.StateMachineType.GetMethod("MoveNext",BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public)!});
        return new {recipe=file,image=recipe.Image,source=Path.Combine(recipe.Root,"Entry.cs"),targets=new[]{boot}.Concat(
            new[]{"Sync","Skip","Async"}.Select(name=>controller.GetMethod(name)!)).Select(m=>new {mvid=m.Module.ModuleVersionId.ToString("D"),token=m.MetadataToken}),
            asyncTargets=expanded.Select(m=>new {mvid=m.Module.ModuleVersionId.ToString("D"),token=m.MetadataToken}),
            @async=new {builder=6,dispatchers=new[]{7,8},completion=9,kickoffs=new[]{5}}};
    }
    internal static async Task<object> Admission(string output,string hookPin,string bootstrapPin,string receiver,string receiverPin)
    {
        int passed=0;void Check(bool value){if(!value)throw new InvalidOperationException("APPLICATION_ADMISSION_FOCUS_FAILED");passed++;}
        var s1=AssemblyLoadContext.Default.Assemblies.Single(a=>a.GetName().Name=="TraceRuntimeWitnessHook");
        string bootstrap=Assembly.GetEntryAssembly()!.Location;
        ControllerHostFile Pin(string path)=>new(path,Hash(File.ReadAllBytes(path)));
        ControllerApplicationAdmission Open(ControllerApplicationRecipe recipe,ControllerParentLaunchLease? parent,string? peerPin=null)
            =>ControllerApplicationAdmission.Open(recipe,s1,new(s1.Location,hookPin),new(bootstrap,bootstrapPin),
                Pin(Path.ChangeExtension(bootstrap,"runtimeconfig.json")),Pin(Path.ChangeExtension(bootstrap,"deps.json")),
                new(receiver,peerPin??receiverPin),parent);
        void Refused(ControllerApplicationRecipe recipe,ControllerParentLaunchLease? parent,string? peerPin=null) {
            try {using var refused=Open(recipe,parent,peerPin);Check(false);}
            catch(InvalidOperationException error){Check(error.Message=="UNVERIFIED_RW_S2_APPLICATION_ADMISSION");}
            Check(parentBinding!.Live&&parentHost!.Live);
            // A failed admission releases its own source/artifact pins.
            using var writer=new FileStream(recipe.Image,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);Check(true);
        }
        var missing=Recipe(output);Refused(missing,null);
        Check(!AssemblyLoadContext.Default.Assemblies.Any(a=>a.GetName().Name==Path.GetFileNameWithoutExtension(missing.Image)));
        var mismatch=Recipe(output);File.AppendAllText(Path.Combine(mismatch.Root,"Entry.cs")," ");Refused(mismatch,parentBinding);
        Check(!AssemblyLoadContext.Default.Assemblies.Any(a=>a.GetName().Name==Path.GetFileNameWithoutExtension(mismatch.Image)));
        Refused(Recipe(output),parentBinding,new string('0',64));
        var recipe=Recipe(output,mutateInputs:true);using var admission=Open(recipe,parentBinding);
        var method=admission.Assembly.GetType("LoadedController")!.GetMethod("Sync")!;
        var source=(IControllerSourceLease)admission;
        Check(admission.Live&&admission.State=="OBSERVED"&&source.Subject(method)==null);
        Check(admission.Session!=Guid.Empty&&admission.ProcessInstance!=Guid.Empty);
        Check(admission.ApplicationName==admission.Assembly.GetName().Name);
        var begun=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var end=new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        admission.Assembly.GetType("Start")!.GetField("Wait")!.SetValue(null,(Func<Task<int>>)(()=>{begun.TrySetResult();return end.Task;}));
        Task<ControllerEntryResult>? running=null;
        try {
            Check((await admission.RunAsync(null!)).Code=="UNVERIFIED_RW_S2_APPLICATION_ADMISSION_ARGUMENTS"&&admission.Live);
            running=Task.Run(()=>admission.RunAsync([]));await begun.Task.WaitAsync(TimeSpan.FromSeconds(10));
            Check(!running.IsCompleted&&source.Subject(method)?.Document=="Entry.cs");
            using(var code=File.OpenRead(recipe.Image)) {
                var alias=new AssemblyLoadContext(null).LoadFromStream(code);
                Check(source.Subject(alias.GetType("LoadedController")!.GetMethod("Sync")!)==null);
            }
            foreach(string file in new[]{recipe.Image,recipe.Symbols,Path.Combine(recipe.Root,"Entry.cs")}) {
                try {using var writer=new FileStream(file,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);Check(false);}
                catch(IOException){Check(true);}
            }
            var independentRecipe=Recipe(output);using var independent=Open(independentRecipe,parentBinding);
            Check(independent.Live&&((IControllerSourceLease)independent).Subject(independent.Assembly.GetType("LoadedController")!.GetMethod("Sync")!)==null);
            Check((await admission.RunAsync([])).Code=="TRACE_STOPPED_RW_S2_APPLICATION_ADMISSION_REPLAY");
            Check(!admission.Live&&source.Subject(method)==null&&independent.Live&&parentBinding!.Live);
            end.TrySetResult(7);Check((await running).Code=="UNVERIFIED_RW_S2_APPLICATION_ADMISSION_REVOKED");
            Check(!admission.Live&&source.Subject(method)==null&&independent.Live);
            using(var writer=new FileStream(recipe.Image,FileMode.Open,FileAccess.Write,FileShare.ReadWrite))Check(true);
        } finally {end.TrySetResult(0);admission.Dispose();if(running!=null)await running;}
        var completedRecipe=Recipe(output);using var completed=Open(completedRecipe,parentBinding);
        var completedMethod=completed.Assembly.GetType("LoadedController")!.GetMethod("Sync")!;
        completed.Assembly.GetType("Start")!.GetField("Wait")!.SetValue(null,(Func<Task<int>>)(()=>Task.FromResult(9)));
        Check((await completed.RunAsync([]))==new ControllerEntryResult("OBSERVED","RW_S2_PINNED_ENTRY_COMPLETED",9));
        Check(!completed.Live&&((IControllerSourceLease)completed).Subject(completedMethod)==null&&parentBinding!.Live);
        Check((await completed.RunAsync([])).Code=="UNVERIFIED_RW_S2_APPLICATION_ADMISSION_CLOSED");
        using(var writer=new FileStream(completedRecipe.Image,FileMode.Open,FileAccess.Write,FileShare.ReadWrite))Check(true);
        return new {state="PASS",passed,failed=0,confirmedClaims=0,wrongConfirmed=0,scope="OWNED_FIXTURE_APPLICATION_RECIPE"};
    }
    static Held? held;
    sealed class Held : IDisposable
    {
        internal ControllerSourceClosure Build=null!;internal ControllerEntryLease Entry=null!;
        internal ControllerApplicationLease Bridge=null!;internal MethodInfo Method=null!;
        internal ControllerApplicationLease Independent=null!;
        internal TaskCompletionSource<int> End=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal Task<ControllerEntryResult> Running=null!;
        internal ControllerApplicationAdmission? Admission;
        internal MethodInfo? AdmissionMethod;
        internal Task<ControllerEntryResult>? AdmissionRunning;
        public void Dispose(){Bridge.Dispose();Independent.Dispose();Admission?.Dispose();Entry.Dispose();Build.Dispose();End.TrySetResult(0);
            Running.GetAwaiter().GetResult();AdmissionRunning?.GetAwaiter().GetResult();}
    }
    internal static async Task<object> Hold(string output,string hookPin,string bootstrapPin,string receiver,string receiverPin,bool requireParent=false)
    {
        if(held!=null)throw new InvalidOperationException("BOOTSTRAP_FOCUS_REPLAY");
        var loaded=Load(output);var value=new Held {Build=loaded.Build,Entry=loaded.Entry};
        try {
            var s1=AssemblyLoadContext.Default.Assemblies.Single(a=>a.GetName().Name=="TraceRuntimeWitnessHook");
            value.Bridge=Application(value.Entry,s1,hookPin,bootstrapPin,receiver,receiverPin,requireParent:requireParent,parent:parentBinding);
            value.Independent=Application(value.Entry,s1,hookPin,bootstrapPin,receiver,receiverPin);
            value.Method=value.Entry.Assembly.GetType("LoadedController")!.GetMethod("Sync")!;
            var begun=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            value.Entry.Assembly.GetType("Start")!.GetField("Wait")!.SetValue(null,(Func<Task<int>>)(()=>{begun.SetResult();return value.End.Task;}));
            value.Running=Task.Run(()=>value.Entry.RunAsync([]));await begun.Task.WaitAsync(TimeSpan.FromSeconds(10));
            if(requireParent) {
                string image=Assembly.GetEntryAssembly()!.Location;
                ControllerHostFile Pin(string path)=>new(path,Hash(File.ReadAllBytes(path)));
                value.Admission=ControllerApplicationAdmission.Open(Recipe(output),s1,new(s1.Location,hookPin),new(image,bootstrapPin),
                    Pin(Path.ChangeExtension(image,"runtimeconfig.json")),Pin(Path.ChangeExtension(image,"deps.json")),new(receiver,receiverPin),parentBinding);
                value.AdmissionMethod=value.Admission.Assembly.GetType("LoadedController")!.GetMethod("Sync")!;
                var admissionBegun=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                value.Admission.Assembly.GetType("Start")!.GetField("Wait")!.SetValue(null,(Func<Task<int>>)(()=>{admissionBegun.TrySetResult();return value.End.Task;}));
                value.AdmissionRunning=Task.Run(()=>value.Admission.RunAsync([]));await admissionBegun.Task.WaitAsync(TimeSpan.FromSeconds(10));
            }
            held=value;return ReadHeld();
        } catch {value.Bridge?.Dispose();value.Independent?.Dispose();value.Admission?.Dispose();value.Entry.Dispose();value.Build.Dispose();value.End.TrySetResult(0);
            if(value.AdmissionRunning!=null)await value.AdmissionRunning;throw;}
    }
    internal static object ReadHeld()
    {
        var value=held??throw new InvalidOperationException("BOOTSTRAP_FOCUS_MISSING");
        int phase=1;
        try {
            bool live=value.Bridge.Live;phase=2;
            bool source=((IControllerSourceLease)value.Bridge).Subject(value.Method)!=null;phase=3;
            bool parentBound=value.Bridge.ParentBound;phase=4;
            bool independentLive=value.Independent.Live;phase=5;
            bool independentSource=((IControllerSourceLease)value.Independent).Subject(value.Method)!=null;phase=6;
            bool admissionLive=value.Admission?.Live==true;phase=7;
            bool admissionSource=value.Admission!=null&&((IControllerSourceLease)value.Admission).Subject(value.AdmissionMethod!)!=null;phase=8;
            return new {pid=Environment.ProcessId,live,source,parentBound,independentLive,independentSource,
                admissionLive,admissionSource,
                entryLive=value.Entry.Live,entryPending=!value.Running.IsCompleted,confirmedClaims=0};
        } catch(Exception) {return new {state="UNVERIFIED",code="HELD_SOURCE_READ_FAILED",phase,confirmedClaims=0};}
    }
    internal static object ReleaseHeld()
    {
        var result=ReadHeld();
        try {held!.Dispose();held=null;return result;}
        catch(Exception) {return new {state="UNVERIFIED",code="HELD_SOURCE_RELEASE_FAILED",confirmedClaims=0};}
    }
    static ControllerApplicationLease Application(ControllerEntryLease entry,Assembly s1,string hookPin,string bootstrapPin,string receiver,string receiverPin,
        ControllerHostFile? image=null,ControllerHostFile? config=null,ControllerHostFile? deps=null,ControllerHostFile? hook=null,
        bool requireParent=false,ControllerParentLaunchLease? parent=null)
    {
        string bootstrap=Assembly.GetEntryAssembly()!.Location;
        ControllerHostFile FilePin(string file)=>new(file,Hash(System.IO.File.ReadAllBytes(file)));
        var hookFile=hook??new(s1.Location,hookPin);var bootstrapFile=image??new(bootstrap,bootstrapPin);
        var configFile=config??FilePin(Path.ChangeExtension(bootstrap,"runtimeconfig.json"));
        var depsFile=deps??FilePin(Path.ChangeExtension(bootstrap,"deps.json"));var peer=new ControllerHostFile(receiver,receiverPin);
        return requireParent?new(entry,s1,hookFile,bootstrapFile,configFile,depsFile,peer,parent)
            :new(entry,s1,hookFile,bootstrapFile,configFile,depsFile,peer);
    }
    internal static async Task<object> Run(string output,string hookPin,string bootstrapPin,string receiver,string receiverPin)
    {
        int passed=0;void Check(bool value){if(!value)throw new InvalidOperationException("BOOTSTRAP_FOCUS_FAILED");passed++;}
        var loaded=Load(output);using var build=loaded.Build;using var entry=loaded.Entry;Check(true);
        var s1=AssemblyLoadContext.Default.Assemblies.Single(a=>a.GetName().Name=="TraceRuntimeWitnessHook");
        var bootstrap=Assembly.GetEntryAssembly()!.ManifestModule;
        var method=entry.Assembly.GetType("LoadedController")!.GetMethod("Sync")!;
        ControllerBootstrapLease Bind(Module? module=null,Assembly? hook=null,string? pin=null,string? bootPin=null,string? peer=null,string? peerPin=null)
            =>new(entry,module??bootstrap,hook??s1,pin??hookPin,bootPin??bootstrapPin,peer??receiver,peerPin??receiverPin);
        void Refused(Func<ControllerBootstrapLease> bind) {
            try {using var bad=bind();Check(false);}catch(InvalidOperationException e){Check(e.Message=="UNVERIFIED_RW_S2_BOOTSTRAP_BINDING");}
        }
        using var bridge=Bind();var source=(IControllerSourceLease)bridge;
        using var application=Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin);
        var applicationSource=(IControllerSourceLease)application;
        using var parentApplication=parentBinding?.Live==true?Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin,
            requireParent:true,parent:parentBinding):null;
        Check(!application.ParentBound);
        if(parentApplication!=null)Check(parentApplication.ParentBound&&parentApplication.Live&&
            ((IControllerSourceLease)parentApplication).Subject(method)==null);
        Check(application.State=="OBSERVED"&&application.Live&&applicationSource.Subject(method)==null);
        Check(application.Session==bridge.Session&&application.ProcessInstance==bridge.ProcessInstance);
        void ApplicationRefused(Func<ControllerApplicationLease> bind) {
            try {using var bad=bind();Check(false);}catch(InvalidOperationException e){Check(e.Message=="UNVERIFIED_RW_S2_APPLICATION_BINDING");}
            Check(application.Live&&bridge.Live&&entry.Live);
        }
        ApplicationRefused(()=>Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin,requireParent:true));
        if(parentApplication!=null) {
            ApplicationRefused(()=>Application(entry,s1,hookPin,bootstrapPin,receiver,new string('0',64),requireParent:true,parent:parentBinding));
            Check(parentApplication.Live&&parentBinding!.Live);
        }
        string actualImage=bootstrap.Assembly.Location;
        foreach(string file in new[]{actualImage,Path.ChangeExtension(actualImage,"runtimeconfig.json"),Path.ChangeExtension(actualImage,"deps.json"),s1.Location}) {
            string copy=Path.Combine(output,"copy-"+Guid.NewGuid().ToString("N")+"-"+Path.GetFileName(file));File.Copy(file,copy);
            var pin=new ControllerHostFile(copy,Hash(File.ReadAllBytes(copy)));
            if(file==actualImage)ApplicationRefused(()=>Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin,image:pin));
            else if(file.EndsWith("runtimeconfig.json",StringComparison.Ordinal))ApplicationRefused(()=>Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin,config:pin));
            else if(file.EndsWith("deps.json",StringComparison.Ordinal))ApplicationRefused(()=>Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin,deps:pin));
            else ApplicationRefused(()=>Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin,hook:pin));
        }
        ApplicationRefused(()=>Application(entry,s1,new string('0',64),bootstrapPin,receiver,receiverPin));
        ApplicationRefused(()=>Application(entry,s1,hookPin,new string('0',64),receiver,receiverPin));
        ApplicationRefused(()=>Application(entry,s1,hookPin,bootstrapPin,receiver,new string('0',64)));
        ApplicationRefused(()=>Application(entry,s1,hookPin,bootstrapPin,s1.Location,hookPin));
        ApplicationRefused(()=>Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin,
            config:new(Path.ChangeExtension(actualImage,"runtimeconfig.json"),new string('0',64))));
        ApplicationRefused(()=>Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin,
            deps:new(Path.ChangeExtension(actualImage,"deps.json"),new string('0',64))));
        // The earlier two-argument loader deliberately lacks the runtime graph.
        // It must not acquire this authenticated application source lifetime.
        var withoutGraph=Load(output,false);
        using(var graphBuild=withoutGraph.Build)using(var graphEntry=withoutGraph.Entry) {
            ApplicationRefused(()=>Application(graphEntry,s1,hookPin,bootstrapPin,receiver,receiverPin));
            Check(graphBuild.Live&&graphEntry.Live&&graphEntry.LoadedSource.Live&&graphEntry.Dependencies==null);
        }
        foreach(string file in new[]{Path.ChangeExtension(actualImage,"runtimeconfig.json"),Path.ChangeExtension(actualImage,"deps.json")}) {
            try {using var write=new FileStream(file,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);Check(false);}catch(IOException){Check(true);}
        }
        Check(bridge.State=="OBSERVED"&&bridge.Live);Check(source.Subject(method)==null);
        Check(bridge.Session!=Guid.Empty&&bridge.ProcessInstance!=Guid.Empty);
        Refused(()=>Bind(pin:new string('0',64)));Refused(()=>Bind(bootPin:new string('0',64)));
        Refused(()=>Bind(peerPin:new string('0',64)));Refused(()=>Bind(peer:s1.Location,peerPin:hookPin));
        Refused(()=>Bind(module:entry.Assembly.ManifestModule));Refused(()=>Bind(hook:entry.Assembly));
        Refused(()=>Bind(pin:hookPin.ToUpperInvariant()));Refused(()=>Bind(pin:"1"));
        Refused(()=>Bind(peer:Path.GetFileName(receiver)));
        Refused(()=>Bind(peer:typeof(object).Assembly.Location,peerPin:Hash(File.ReadAllBytes(typeof(object).Assembly.Location))));
        string pipeName="trace-bootstrap-focus-"+Guid.NewGuid().ToString("N");
        using(var server=new NamedPipeServerStream(pipeName,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous))
        using(var client=new NamedPipeClientStream(".",pipeName,PipeDirection.InOut,PipeOptions.Asynchronous)) {
            var connected=server.WaitForConnectionAsync();await client.ConnectAsync(5000);await connected.WaitAsync(TimeSpan.FromSeconds(5));
            Check(ControllerBootstrapLease.ChannelLive(client));
            server.Disconnect();Check(!ControllerBootstrapLease.ChannelLive(client));
            client.Dispose();Check(!ControllerBootstrapLease.ChannelLive(client));
        }
        foreach(var pinned in new[]{s1.Location,bootstrap.Assembly.Location,receiver}) {
            try {using var write=new FileStream(pinned,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);Check(false);}
            catch(IOException){Check(true);}
        }
        using(var code=File.OpenRead(s1.Location)) {
            var alias=new AssemblyLoadContext(null).LoadFromStream(code);Refused(()=>Bind(hook:alias));
        }
        using(var code=File.OpenRead(bootstrap.Assembly.Location)) {
            var alias=new AssemblyLoadContext(null).LoadFromStream(code);Refused(()=>Bind(module:alias.ManifestModule));
        }
        Check(bridge.Live&&source.Subject(method)==null);
        var begin=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var done=new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        entry.Assembly.GetType("Start")!.GetField("Wait")!.SetValue(null,(Func<Task<int>>)(()=>{begin.SetResult();return done.Task;}));
        var running=Task.Run(()=>entry.RunAsync([]));await begin.Task.WaitAsync(TimeSpan.FromSeconds(10));
        Check(!running.IsCompleted&&source.Subject(method)?.Document=="Entry.cs");
        Check(application.Live&&applicationSource.Subject(method)?.Document=="Entry.cs");
        if(parentApplication!=null) {
            Check(parentApplication.ParentBound&&((IControllerSourceLease)parentApplication).Subject(method)?.Document=="Entry.cs");
            parentApplication.Dispose();
            Check(!parentApplication.Live&&((IControllerSourceLease)parentApplication).Subject(method)==null);
            Check(parentBinding!.Live&&parentHost!.Live&&application.Live&&bridge.Live&&entry.Live);
            using var freshParent=Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin,requireParent:true,parent:parentBinding);
            Check(freshParent.ParentBound&&((IControllerSourceLease)freshParent).Subject(method)!=null);
        }
        using(var code=File.OpenRead(loaded.Image)) {
            var alias=new AssemblyLoadContext(null).LoadFromStream(code);
            Check(source.Subject(alias.GetType("LoadedController")!.GetMethod("Sync")!)==null);
            Check(applicationSource.Subject(alias.GetType("LoadedController")!.GetMethod("Sync")!)==null);
        }
        using(var independentlyBound=Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin)) {
            application.Host.Dispose();
            Check(!application.Live&&application.State=="UNVERIFIED"&&applicationSource.Subject(method)==null);
            Check(!application.Live&&applicationSource.Subject(method)==null);
            Check(bridge.Live&&source.Subject(method)!=null&&entry.Live&&!running.IsCompleted);
            Check(independentlyBound.Live&&((IControllerSourceLease)independentlyBound).Subject(method)!=null);
            using var fresh=Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin);
            independentlyBound.Dispose();Check(!independentlyBound.Live&&((IControllerSourceLease)independentlyBound).Subject(method)==null);
            Check(fresh.Live&&((IControllerSourceLease)fresh).Subject(method)!=null);
        }
        using(var independent=Bind()) {
            bridge.Dispose();Check(!bridge.Live&&source.Subject(method)==null);
            Check(independent.Live&&((IControllerSourceLease)independent).Subject(method)!=null);
            // A dependency lifetime must revoke an authenticated retained bridge
            // even while its exact loaded source and the Receiver remain live.
            // Keep an independent application bridge in the same S1 epoch live.
            var separate=Load(output);
            using(var separateBuild=separate.Build)using(var separateEntry=separate.Entry)
            using(var separateBridge=new ControllerBootstrapLease(separateEntry,bootstrap,s1,hookPin,bootstrapPin,receiver,receiverPin)) {
                using var separateApplication=Application(separateEntry,s1,hookPin,bootstrapPin,receiver,receiverPin);
                var separateMethod=separateEntry.Assembly.GetType("LoadedController")!.GetMethod("Sync")!;
                var separateSource=(IControllerSourceLease)separateBridge;
                separateEntry.Assembly.GetType("Start")!.GetField("Wait")!.SetValue(null,(Func<Task<int>>)(()=>Task.FromResult(9)));
                Check((await separateEntry.RunAsync([]))==new ControllerEntryResult("OBSERVED","RW_S2_PINNED_ENTRY_COMPLETED",9));
                Check(separateBridge.Live&&separateSource.Subject(separateMethod)!=null);
                Check(separateApplication.Live&&((IControllerSourceLease)separateApplication).Subject(separateMethod)!=null);
                separateEntry.Dependencies!.Dispose();
                Check(separateBuild.Live&&separateEntry.LoadedSource.Live&&!separateEntry.Live);
                Check(!separateBridge.Live&&separateBridge.State=="UNVERIFIED"&&separateSource.Subject(separateMethod)==null);
                Check(!separateBridge.Live&&separateSource.Subject(separateMethod)==null);
                Check(!separateApplication.Live&&((IControllerSourceLease)separateApplication).Subject(separateMethod)==null);
                Check(independent.Live&&((IControllerSourceLease)independent).Subject(method)!=null&&!running.IsCompleted);
            }
            using var finalApplication=Application(entry,s1,hookPin,bootstrapPin,receiver,receiverPin);
            Check(finalApplication.Live&&((IControllerSourceLease)finalApplication).Subject(method)!=null);
            build.Dispose();Check(!independent.Live&&((IControllerSourceLease)independent).Subject(method)==null);
            Check(!finalApplication.Live&&((IControllerSourceLease)finalApplication).Subject(method)==null);
        }
        done.SetResult(7);Check((await running).Code=="UNVERIFIED_RW_S2_SOURCE_ENTRY_REVOKED");
        Refused(()=>Bind());Check(!bridge.Live);
        return new {state="PASS",passed,failed=0,confirmedClaims=0,wrongConfirmed=0,scope="OWNED_FIXTURE_S1_BOOTSTRAP_SOURCE"};
    }
}
