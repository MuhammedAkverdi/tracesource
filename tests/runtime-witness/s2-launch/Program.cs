using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;

[Route("probe")]
public sealed class ProbeController : ControllerBase
{
    internal static int Calls, Skipped, AsyncCalls;
    [HttpGet("sync")][MethodImpl(MethodImplOptions.NoInlining)]
    public IActionResult Sync() { Calls++; return Ok(); }
    [HttpGet("skip")][ServiceFilter(typeof(SkipFilter))][MethodImpl(MethodImplOptions.NoInlining)]
    public IActionResult Skip() { Skipped++; return Ok(); }
    [HttpGet("async")][MethodImpl(MethodImplOptions.NoInlining)]
    public async Task<IActionResult> Async() { AsyncCalls++; await Task.Delay(5); return Ok(); }
}
public sealed class SkipFilter : IActionFilter
{
    public void OnActionExecuting(ActionExecutingContext context) => context.Result = new StatusCodeResult(409);
    public void OnActionExecuted(ActionExecutedContext context) { }
}
static class Program
{
    static async Task Main(string[] args)
    {
        if(args[0]=="--bootstrap-recipe") {
            Console.WriteLine(JsonSerializer.Serialize(BootstrapTests.BootstrapRecipe(args[1],args[2])));return;
        }
        if (args[0] == "--targets") {
            var parser = Assembly.Load("Microsoft.AspNetCore.Server.Kestrel.Core").GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.HttpProtocol", true)!
                .GetNestedTypes(BindingFlags.NonPublic).Single(t => t.Name.StartsWith("<ProcessRequests>", StringComparison.Ordinal))
                .GetMethod("MoveNext", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)!;
            Console.WriteLine(JsonSerializer.Serialize(new[] { parser }.Concat(new[] { "Sync", "Skip", "Async" }.Select(n => typeof(ProbeController).GetMethod(n)!))
                .Select(m => new { mvid = m.Module.ModuleVersionId.ToString("D"), token = m.MetadataToken })));
            return;
        }
        if(args[0]=="--async-plan") {
            var parser=Assembly.Load("Microsoft.AspNetCore.Server.Kestrel.Core").GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.HttpProtocol",true)!
                .GetNestedTypes(BindingFlags.NonPublic).Single(t=>t.Name.StartsWith("<ProcessRequests>",StringComparison.Ordinal)).GetMethod("MoveNext",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)!;
            var kickoff=typeof(ProbeController).GetMethod("Async")!;
            var targets=new[]{parser,typeof(ProbeController).GetMethod("Sync")!,typeof(ProbeController).GetMethod("Skip")!,kickoff,Trace.ReceivingRequestSpike.ReceivingAsyncProof.Builder}
                .Concat(Trace.ReceivingRequestSpike.ReceivingAsyncProof.Dispatchers).Concat(new[]{Trace.ReceivingRequestSpike.ReceivingAsyncProof.Completion,
                    kickoff.GetCustomAttribute<AsyncStateMachineAttribute>()!.StateMachineType.GetMethod("MoveNext",BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public)!});
            Console.WriteLine(JsonSerializer.Serialize(new {targets=targets.Select(m=>new {mvid=m.Module.ModuleVersionId.ToString("D"),token=m.MetadataToken}),
                @async=new {builder=5,dispatchers=new[]{6,7},completion=8,kickoffs=new[]{4}}}));return;
        }
        BootstrapTests.ProbeEarlyPins();
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { Args = [] });
        builder.Logging.ClearProviders(); builder.WebHost.UseUrls("http://127.0.0.1:" + int.Parse(args[0]));
        builder.Services.AddControllers(); builder.Services.AddScoped<SkipFilter>();
        var app = builder.Build(); app.MapControllers();
        if(args.Length==6) {
            app.MapGet("/host-selection",()=>BootstrapTests.HostSelection());
            app.MapGet("/parent-start",(bool? wrongHostPin)=>BootstrapTests.ParentStart(wrongHostPin==true));
            app.MapGet("/parent-read",()=>BootstrapTests.ParentRead());
            app.MapGet("/parent-release",()=>BootstrapTests.ParentRelease());
            app.MapGet("/bridge",()=>BootstrapTests.Run(args[1],args[2],args[3],args[4],args[5]));
            app.MapGet("/application-admission",()=>BootstrapTests.Admission(args[1],args[2],args[3],args[4],args[5]));
            app.MapGet("/bridge-hold",async(bool? requireParent)=> {
                try {return await BootstrapTests.Hold(args[1],args[2],args[3],args[4],args[5],requireParent==true);}
                catch(InvalidOperationException error) {return (object)new {state="UNVERIFIED",code=error.Message=="UNVERIFIED_RW_S2_APPLICATION_BINDING"?
                    "PARENT_APPLICATION_BINDING_REFUSED":"PARENT_APPLICATION_HOLD_FAILED",confirmedClaims=0};}
            });
            app.MapGet("/bridge-read",()=>BootstrapTests.ReadHeld());
            app.MapGet("/bridge-release",()=>BootstrapTests.ReleaseHeld());
        }
        // Fixture oracle exposes counts/enums only. No host IDs or request data.
        app.MapGet("/stats", () => {
            // The source negative tests deliberately retain foreign-context
            // aliases. The stats oracle reads only the actual Default hooks.
            var hook = System.Runtime.Loader.AssemblyLoadContext.Default.Assemblies.SingleOrDefault(a => a.GetName().Name == "TraceRuntimeWitnessS2Hook");
            var s1 = System.Runtime.Loader.AssemblyLoadContext.Default.Assemblies.SingleOrDefault(a => a.GetName().Name == "TraceRuntimeWitnessHook");
            bool admitted = (bool?)s1?.GetType("StartupHook")?.GetField("Admitted", BindingFlags.NonPublic | BindingFlags.Static)?.GetValue(null) == true;
            var read = hook?.GetType("Trace.RuntimeWitness.Hosting.ReceivingHost")?.GetMethod("Read", BindingFlags.NonPublic | BindingFlags.Static)?.Invoke(null, null);
            var snapshot = read == null ? default : JsonSerializer.SerializeToElement(read);
            var authority = hook?.GetType("Trace.RuntimeWitness.Hosting.ReceivingHost")?.GetField("authority", BindingFlags.NonPublic | BindingFlags.Static)?.GetValue(null);
            // Enum/count-only failure oracle. This does not enable evidence.
            var nativeStatus = authority?.GetType().GetMethod("Status", BindingFlags.NonPublic | BindingFlags.Instance)?.Invoke(authority, null);
            return new { s1Admitted = admitted, loaded = hook != null, state = read == null ? "UNVERIFIED" : snapshot.GetProperty("State").GetString(),
                code = read == null ? "UNVERIFIED_RW_S2_HOST_NOT_LOADED" : snapshot.GetProperty("Code").GetString(),
                methods = read == null ? 0 : snapshot.GetProperty("Methods").GetArrayLength(),
                requests = read == null ? 0 : snapshot.GetProperty("Requests").GetInt32(),
                confirmedClaims = read == null ? 0 : snapshot.GetProperty("ConfirmedClaims").GetInt32(),
                calls = ProbeController.Calls, skipped = ProbeController.Skipped, asyncCalls = ProbeController.AsyncCalls, nativeStatus };
        });
        await app.RunAsync();
    }
}
