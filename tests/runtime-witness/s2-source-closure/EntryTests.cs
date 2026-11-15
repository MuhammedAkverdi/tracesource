using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;
using Microsoft.CodeAnalysis.Text;
using Trace.RuntimeWitness.ControllerComposition;

static class EntryTests
{
    const string Prefix="using System; using System.Threading.Tasks; using Microsoft.AspNetCore.Mvc; namespace EntryProof; public sealed class BankController:ControllerBase { public IActionResult Read(){return Ok();} } public static class Start { public static int Calls; public static Func<Task<int>>? Wait; ";
    static int sequence;
    static readonly UTF8Encoding Utf8=new(false,true);
    static string Hash(byte[] bytes)=>Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    static (ControllerSourceClosure Build,string Image,string Pdb) Build(string output,ControllerReferenceInput[] refs,string body)
    {
        string name="PinnedEntry"+(++sequence);string root=Path.Combine(output,name);Directory.CreateDirectory(root);
        string text=Prefix+body+"}";byte[] bytes=Utf8.GetBytes(text);File.WriteAllBytes(Path.Combine(root,"Entry.cs"),bytes);
        var tree=CSharpSyntaxTree.ParseText(SourceText.From(text,Utf8,SourceHashAlgorithm.Sha256),new CSharpParseOptions(LanguageVersion.CSharp12),"Entry.cs");
        var compilation=CSharpCompilation.Create(name,[tree],refs.Select(r=>MetadataReference.CreateFromFile(r.File)),
            new CSharpCompilationOptions(OutputKind.ConsoleApplication,optimizationLevel:OptimizationLevel.Release,deterministic:true));
        string image=Path.Combine(root,name+".dll"),pdb=Path.Combine(root,name+".pdb");
        using(var pe=File.Create(image))using(var symbols=File.Create(pdb))
            if(!compilation.Emit(pe,symbols,options:new EmitOptions(debugInformationFormat:DebugInformationFormat.PortablePdb,pdbFilePath:name+".pdb")).Success)
                throw new InvalidOperationException("ENTRY_FIXTURE_EMIT_FAILED");
        return (ControllerSourceClosure.Rebuild(root,[new("Entry.cs",Hash(bytes))],refs,
            new(name,LanguageVersion.CSharp12,OptimizationLevel.Release,false,[],Output:OutputKind.ConsoleApplication),image,pdb),image,pdb);
    }
    static void Refused(Action action,string suffix,string label,Action<bool,string> check)
    {
        try {action();check(false,label);}catch(InvalidOperationException e){check(e.Message=="UNVERIFIED_RW_S2_SOURCE_"+suffix,label);}
    }
    internal static void Run(string output,ControllerReferenceInput[] refs,Action<bool,string> check)
    {
        const string main="public static int Main(string[] args){Calls++;new BankController().Read();return args.Length+40;}";
        var fixture=Build(output,refs,main);
        using(var build=fixture.Build)using(var entry=build.LoadEntryPinned(fixture.Image,fixture.Pdb)) {
            var source=(IControllerSourceLease)entry;var method=entry.Assembly.GetType("EntryProof.BankController")!.GetMethod("Read")!;
            check(source.Subject(method)==null,"entry_no_source_admission_before_execution");
            check(AssemblyLoadContext.GetLoadContext(entry.Assembly)==AssemblyLoadContext.Default,"entry_actual_default_context");
            check(Assembly.GetEntryAssembly()!=entry.Assembly,"controlled_loader_not_normal_dotnet_entry_attestation");
            var result=entry.RunAsync(["owned-fixture"]).GetAwaiter().GetResult();
            check(result==new ControllerEntryResult("OBSERVED","RW_S2_PINNED_ENTRY_COMPLETED",41),"actual_entry_exit_and_arguments");
            check((int)entry.Assembly.GetType("EntryProof.Start")!.GetField("Calls")!.GetValue(null)! ==1,"entry_actually_executed_once");
            check(source.Subject(method)?.Document=="Entry.cs","entry_same_loaded_controller_source");
            using(var pe=new MemoryStream(File.ReadAllBytes(fixture.Image)))using(var symbols=new MemoryStream(File.ReadAllBytes(fixture.Pdb))) {
                var alias=new AssemblyLoadContext(null).LoadFromStream(pe,symbols);
                check(source.Subject(alias.GetType("EntryProof.BankController")!.GetMethod("Read")!)==null,"entry_same_mvid_foreign_module_rejected");
            }
            Refused(()=>build.LoadEntryPinned(fixture.Image,fixture.Pdb),"ENTRY_PRELOADED","entry_duplicate_default_load_rejected",check);
            check(source.Subject(method)!=null,"entry_duplicate_load_preserves_independent_lease");
            check(entry.RunAsync([]).Result.State=="TRACE_STOPPED","entry_second_main_replay_stops");
            check(!entry.Live&&source.Subject(method)==null,"entry_replay_revokes_source");
        }
        fixture=Build(output,refs,"public static void Main(){Calls++;}");
        using(var build=fixture.Build)using(var entry=build.LoadEntryPinned(fixture.Image,fixture.Pdb)) {
            check(entry.RunAsync([]).Result.ExitCode==0,"entry_void_noargs_runs");
            entry.Dispose();check(entry.RunAsync([]).Result.Code=="UNVERIFIED_RW_S2_SOURCE_ENTRY_CLOSED","entry_closed_refused");
        }
        fixture=Build(output,refs,main);
        using(var build=fixture.Build)using(var entry=build.LoadEntryPinned(fixture.Image,fixture.Pdb)) {
            build.Dispose();check(entry.RunAsync([]).Result.State=="UNVERIFIED","entry_build_close_before_execution");
            check((int)entry.Assembly.GetType("EntryProof.Start")!.GetField("Calls")!.GetValue(null)! ==0,"entry_closed_build_never_executes");
        }
        fixture=Build(output,refs,"public static int Main(){throw new Exception(\"CANARY_CUSTOMER_EXCEPTION\");}");
        using(var build=fixture.Build)using(var entry=build.LoadEntryPinned(fixture.Image,fixture.Pdb)) {
            var result=entry.RunAsync([]).Result;
            check(result.Code=="UNVERIFIED_RW_S2_SOURCE_ENTRY_FAILED"&&result.ExitCode==null,"entry_exception_fixed_private_code");
            check(!entry.Live,"entry_exception_revokes_source");
        }
        fixture=Build(output,refs,main);
        using(var build=fixture.Build) {
            Refused(()=>build.LoadPinned(fixture.Image,fixture.Pdb),"LOAD_PROFILE","console_separate_library_load_rejected",check);
            string alias=Path.Combine(output,"entry-alias.dll");byte[] bytes=File.ReadAllBytes(fixture.Image);bytes[^1]^=1;File.WriteAllBytes(alias,bytes);
            Refused(()=>build.LoadEntryPinned(alias,fixture.Pdb),"ARTIFACT_MISMATCH","entry_artifact_substitution_rejected",check);
            using var entry=build.LoadEntryPinned(fixture.Image,fixture.Pdb);check(entry.RunAsync([]).Result.ExitCode==40,"entry_fresh_after_artifact_refusal");
        }
        foreach(string mode in new[]{"complete","build-close","lease-close","replay"}) {
            fixture=Build(output,refs,"public static async Task<int> Main(){Calls++;return await Wait!();}");
            using var build=fixture.Build;using var entry=build.LoadEntryPinned(fixture.Image,fixture.Pdb);
            var called=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var finish=new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
            entry.Assembly.GetType("EntryProof.Start")!.GetField("Wait")!.SetValue(null,(Func<Task<int>>)(()=>{called.SetResult();return finish.Task;}));
            var run=Task.Run(()=>entry.RunAsync([]));
            if(!called.Task.Wait(TimeSpan.FromSeconds(10)))throw new InvalidOperationException("ENTRY_FIXTURE_TIMEOUT");
            check(!run.IsCompleted,"entry_actual_async_main_completion_pending");
            if(mode=="build-close")build.Dispose();
            if(mode=="lease-close")entry.Dispose();
            if(mode=="replay")check(entry.RunAsync([]).Result.State=="TRACE_STOPPED","entry_concurrent_main_replay_stops");
            finish.SetResult(23);
            if(!run.Wait(TimeSpan.FromSeconds(10)))throw new InvalidOperationException("ENTRY_FIXTURE_TIMEOUT");
            check(mode!="complete"?run.Result.Code=="UNVERIFIED_RW_S2_SOURCE_ENTRY_REVOKED":run.Result.ExitCode==23,"entry_async_main_completion_or_revocation_"+mode);
        }
    }
}
