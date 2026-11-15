using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using Trace.RuntimeWitness.ControllerComposition;
using Trace.RuntimeWitness.Hosting;

internal static class Program
{
    // The Receiver independently pins an entry-module method in its launch map.
    // This marker is never controller evidence; actual loaded actions have
    // separate MVID/token slots validated before application Main runs.
    [MethodImpl(MethodImplOptions.NoInlining)]
    public static void LaunchTarget() { }
    static async Task<int> Main(string[] args)
    {
        try {
            using var compilerPin=CompilerDependencyPin.Open(AppContext.BaseDirectory);
            if(args.Length==5&&args[0]=="--capture-recipe") {
                try {Console.WriteLine(ApplicationRecipeCapture.Create(args[1],args[2],args[3],args[4]));return 0;}
                catch(InvalidOperationException error) when(error.Message is
                    "UNVERIFIED_RW_S2_RECIPE_CAPTURE_RUNTIME_ALIAS" or "UNVERIFIED_RW_S2_RECIPE_CAPTURE_LANGUAGE" or
                    "UNVERIFIED_RW_S2_RECIPE_CAPTURE_OUTPUT") {
                    Console.WriteLine(error.Message);return 3;
                }
            }
            int separator=5;
            string? observation=null;
            if(args.Length>=8&&args[5]=="--admission-observation") {observation=Path.GetFullPath(args[6]);separator=7;}
            if(args.Length<=separator||args[separator]!="--")return 3;
            void Observe(string state,string code) {
                if(observation==null)return;
                // Diagnostics only; never read by an evidence authority.
                File.WriteAllText(observation,System.Text.Json.JsonSerializer.Serialize(new {
                    state,code,pid=Environment.ProcessId,bootstrapMvid=Assembly.GetEntryAssembly()!.ManifestModule.ModuleVersionId,
                    confirmedClaims=0,authority="NONE"}));
            }
            var s1=AssemblyLoadContext.Default.Assemblies.Single(a=>a.GetName().Name=="TraceRuntimeWitnessHook");
            // The S1 hook connects on a background thread. Await its bounded
            // startup fence before opening recipe inputs or running Main.
            // These flags are readiness only; application admission still
            // independently verifies the actual Receiver pipe/process/pins.
            var startup=s1.GetType("StartupHook",true)!;
            var flags=BindingFlags.NonPublic|BindingFlags.Static;
            var admitted=startup.GetField("Admitted",flags)!;
            var stopped=startup.GetField("Stopped",flags)!;
            var deadline=System.Diagnostics.Stopwatch.StartNew();
            while(admitted.GetValue(null) is not true) {
                if(stopped.GetValue(null) is true||deadline.ElapsedMilliseconds>=5000)return 3;
                await Task.Delay(10).ConfigureAwait(false);
            }
            using var input=ControllerApplicationRecipeInput.Open(args[0]);
            string image=Assembly.GetEntryAssembly()!.Location;
            using var diagnostics=observation==null?null:new ApplicationDiagnostics(observation+".mvc.json");
            var result=await ReceivingHost.RunApplicationAsync(input.Recipe,s1,
                new(s1.Location,args[1]),new(image,args[2]),
                ControllerApplicationRecipeInput.Pin(Path.ChangeExtension(image,"runtimeconfig.json")),
                ControllerApplicationRecipeInput.Pin(Path.ChangeExtension(image,"deps.json")),
                new(args[3],args[4]),args.Skip(separator+1).ToArray(),Observe);
            if(result.State!="OBSERVED")Observe(result.State,result.Code);
            return result.State=="OBSERVED"?result.ExitCode??0:3;
        } catch (InvalidOperationException error) when(error.Message==CompilerDependencyPin.Code) {
            Console.WriteLine(CompilerDependencyPin.Code);return 3;
        } catch {
            // Never export a recipe, path, argument or application exception.
            Console.WriteLine("UNVERIFIED_RW_S2_BOOTSTRAP_APPLICATION");return 3;
        }
    }
}
