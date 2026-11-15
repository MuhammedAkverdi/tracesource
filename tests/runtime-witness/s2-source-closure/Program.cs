using System.Reflection;
using System.Runtime.CompilerServices;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;
using Microsoft.CodeAnalysis.Text;
using Trace.RuntimeWitness.ControllerComposition;

static class Program
{
    const string A="using Microsoft.AspNetCore.Mvc; namespace Proof; public sealed class BankController:ControllerBase { public IActionResult Read(){ return Ok(); } }";
    const string B="""
using Microsoft.AspNetCore.Mvc;
using System.Threading.Tasks;
using System.Runtime.CompilerServices;
namespace Proof;
public sealed class SiblingController:ControllerBase {
    public IActionResult Read(){ return BadRequest(); }
    public Task<IActionResult> Async(){ return Task.FromResult<IActionResult>(Ok()); }
    public async Task<IActionResult> Awaited(){ await Task.Yield(); return Ok(); }
    public async Task<IActionResult> Other(){ await Task.Yield(); return BadRequest(); }
    [NonAction] public async Task<IActionResult> Helper(){ await Task.Yield(); return Ok(); }
    public async ValueTask<IActionResult> Value(){ await Task.Yield(); return Ok(); }
    public async Task<int> Integer(){ await Task.Yield(); return 1; }
    [AsyncStateMachine(typeof(Fake))] public Task<IActionResult> Forged(){ return Task.FromResult<IActionResult>(Ok()); }
}
[CompilerGenerated] public struct Fake:IAsyncStateMachine {
    public AsyncTaskMethodBuilder<IActionResult> Builder;
    public void MoveNext(){}
    public void SetStateMachine(IAsyncStateMachine state){}
}
""";
    static readonly UTF8Encoding Utf8=new(false,true);
    static readonly ControllerCompilerProfile Profile=new("OperatorControllerProof",LanguageVersion.CSharp12,OptimizationLevel.Release,false,[]);
    static int passed,failed;static readonly List<string> failures=[];
    static void Check(bool value,string code){if(value)passed++;else {failed++;failures.Add(code);}}
    static string Hash(byte[] bytes)=>Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    static string HashFile(string path)=>Hash(File.ReadAllBytes(path));
    static void Refused(Action action,string code,string label)
    {
        try {action();Check(false,label);}
        catch(InvalidOperationException e){Check(e.Message=="UNVERIFIED_RW_S2_SOURCE_"+code,label);}
        catch {Check(false,label+"_unexpected_exception");}
    }
    static void Locked(string path,string label)
    {
        try {using var write=new FileStream(path,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);Check(false,label);}
        catch(IOException){Check(true,label);}
    }
    // Independent artifact builder: not the producer under test. It emits the
    // owned fixture first; the producer subsequently reads disk inputs itself.
    static void Emit(string root,string image,string pdb,ControllerReferenceInput[] refs,string a=A,string b=B,
        ControllerCompilerProfile? profile=null)
    {
        profile??=Profile;
        var trees=new[]{("Views/Controller.cs",a),("Sibling.cs",b)}.Select(t=>CSharpSyntaxTree.ParseText(
            SourceText.From(t.Item2,Utf8,SourceHashAlgorithm.Sha256),new CSharpParseOptions(profile.Language,preprocessorSymbols:profile.Defines),t.Item1));
        var compiler=CSharpCompilation.Create(profile.AssemblyName,trees,refs.Select(r=>MetadataReference.CreateFromFile(r.File)),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary,optimizationLevel:profile.Optimization,allowUnsafe:profile.AllowUnsafe,deterministic:true));
        using var code=new FileStream(image,FileMode.Create);using var symbols=new FileStream(pdb,FileMode.Create);
        if(!compiler.Emit(code,symbols,options:new EmitOptions(debugInformationFormat:DebugInformationFormat.PortablePdb,pdbFilePath:profile.AssemblyName+".pdb")).Success)
            throw new InvalidOperationException("FIXTURE_EMIT_FAILED");
    }
    static int Main(string[] args)
    {
        if(args.Length==7&&args[0]=="--host-launch-child")return HostLaunchTests.Child(args);
        if(args.Length==10&&args[0]=="--pinned-launch-child")return PinnedLaunchTests.Child(args);
        if(args.Length==13&&args[0]=="--parent-binding-child")return ParentLaunchTests.Child(args);
        try {
            string root=Path.Combine(args[0],"snapshot");Directory.CreateDirectory(Path.Combine(root,"Views"));
            string a=Path.Combine(root,"Views","Controller.cs"),b=Path.Combine(root,"Sibling.cs");
            File.WriteAllText(a,A,Utf8);File.WriteAllText(b,B,Utf8);
            string image=Path.Combine(args[0],"controller.dll"),pdb=Path.Combine(args[0],"controller.pdb");
            var refs=((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator)
                .Distinct(StringComparer.OrdinalIgnoreCase).Order(StringComparer.Ordinal).Select(p=>new ControllerReferenceInput(p,HashFile(p))).ToArray();
            var sources=new[]{new ControllerSourceInput("Views/Controller.cs",HashFile(a)),new ControllerSourceInput("Sibling.cs",HashFile(b))};
            Emit(root,image,pdb,refs);
            using(var build=ControllerSourceClosure.Rebuild(root,sources,refs,Profile,image,pdb)) {
                using var lease=build.LoadPinned(image,pdb);
                var method=lease.Assembly.GetType("Proof.BankController")!.GetMethod("Read")!;
                var sibling=lease.Assembly.GetType("Proof.SiblingController")!.GetMethod("Read")!;
                var subject=lease.Subject(method)!;
                Check(lease.Live&&subject.Hash==sources[0].Sha256,"exact_snapshot_checksum");
                Check(subject.Document==sources[0].File&&subject.Start==A.IndexOf("public IActionResult",StringComparison.Ordinal)&&
                    A.Substring(subject.Start,subject.Length)=="public IActionResult Read(){ return Ok(); }","exact_file_span");
                Check(lease.Subject(sibling)?.Document=="Sibling.cs","separate_source_identity");
                Check(lease.Subject(lease.Assembly.GetType("Proof.SiblingController")!.GetMethod("Async")!)==null,"async_source_not_sync_authority");
                var type=lease.Assembly.GetType("Proof.SiblingController")!;
                var awaited=type.GetMethod("Awaited")!;
                var asyncSubject=lease.AsyncSubject(awaited);
                var other=lease.AsyncSubject(type.GetMethod("Other")!);
                Check(asyncSubject!=null&&asyncSubject.Mvid==awaited.Module.ModuleVersionId&&asyncSubject.KickoffToken==awaited.MetadataToken,
                    "async_pinned_kickoff_metadata_identity");
                var move=awaited.GetCustomAttribute<AsyncStateMachineAttribute>()!.StateMachineType.GetMethod("MoveNext",BindingFlags.Instance|BindingFlags.NonPublic)!;
                Check(asyncSubject?.MoveNextToken==move.MetadataToken,"async_exact_pdb_kickoff_move_next_link");
                Check(asyncSubject?.Source.Document=="Sibling.cs"&&asyncSubject.Source.Hash==sources[1].Sha256&&
                    B.Substring(asyncSubject.Source.Start,asyncSubject.Source.Length)=="public async Task<IActionResult> Awaited(){ await Task.Yield(); return Ok(); }",
                    "async_exact_snapshot_method_span");
                Check(other!=null&&other.MoveNextToken!=asyncSubject?.MoveNextToken&&other.KickoffToken!=asyncSubject?.KickoffToken,
                    "two_async_actions_have_distinct_compiler_identities");
                Check(lease.Subject(awaited)==null,"async_source_certificate_never_admits_sync_invocation");
                foreach(var name in new[]{"Async","Helper","Value","Integer","Forged","Read"})
                    Check(lease.AsyncSubject(type.GetMethod(name)!)==null,"async_profile_reject_"+name);
                using(var alias=build.LoadPinned(image,pdb))Check(lease.AsyncSubject(alias.Assembly.GetType("Proof.SiblingController")!.GetMethod("Awaited")!)==null,
                    "async_same_mvid_foreign_load_rejected");
                Check(lease.Subject(typeof(Program).GetMethod("Main",BindingFlags.Static|BindingFlags.NonPublic)!)==null,"foreign_loaded_module_rejected");
                using(var alias=build.LoadPinned(image,pdb))Check(lease.Subject(alias.Assembly.GetType("Proof.BankController")!.GetMethod("Read")!)==null,"same_mvid_foreign_load_rejected");
                foreach(var file in new[]{a,b,image,pdb,refs[0].File,typeof(CSharpCompilation).Assembly.Location})Locked(file,"live_pin_"+Path.GetFileName(file));
                lease.Dispose();Check(lease.Subject(method)==null&&!lease.Live,"source_close_revocation");
                Check(lease.AsyncSubject(awaited)==null,"async_source_close_revocation");
            }
            using(var build=ControllerSourceClosure.Rebuild(root,sources,refs,Profile,image,pdb)) {
                using var lease=build.LoadPinned(image,pdb);var method=lease.Assembly.GetType("Proof.BankController")!.GetMethod("Read")!;
                build.Dispose();Check(!lease.Live&&lease.Subject(method)==null,"build_close_revocation");
                Refused(()=>build.LoadPinned(image,pdb),"BUILD_CLOSED","closed_build_cannot_load");
            }
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {Sha256=new string('0',64)},sources[1]],refs,Profile,image,pdb),"INPUT_HASH","wrong_source_hash");
            Refused(()=>ControllerSourceClosure.Rebuild(root,sources,[refs[0] with {Sha256=new string('0',64)},..refs.Skip(1)],Profile,image,pdb),"INPUT_HASH","wrong_reference_hash");
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0],sources[0]],refs,Profile,image,pdb),"SOURCE_PATH","duplicate_source");
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {File="../escape.cs"}],refs,Profile,image,pdb),"SOURCE_PATH","source_escape");
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {File=a}],refs,Profile,image,pdb),"SOURCE_PATH","absolute_source");
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {File="Views\\Controller.cs"}],refs,Profile,image,pdb),"SOURCE_PATH","noncanonical_source");
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {File="Views/Controller.cs:alias.cs"}],refs,Profile,image,pdb),"SOURCE_PATH","alternate_stream_source");
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {File="Views./Controller.cs"}],refs,Profile,image,pdb),"SOURCE_PATH","trailing_dot_source_alias");
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {File="Views /Controller.cs"}],refs,Profile,image,pdb),"SOURCE_PATH","trailing_space_source_alias");
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {File="Missing.cs"}],refs,Profile,image,pdb),"INPUT_UNAVAILABLE","missing_file_private_refusal");
            Refused(()=>ControllerSourceClosure.Rebuild("\\\\127.0.0.1\\unregistered",sources,refs,Profile,image,pdb),"PATH_UNSUPPORTED","network_source_before_io");
            string junction=Path.Combine(args[0],"snapshot-link");
            var linkStart=new ProcessStartInfo("cmd.exe") {UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
            foreach(var item in new[]{"/c","mklink","/J",junction,root})linkStart.ArgumentList.Add(item);
            using(var link=Process.Start(linkStart)!) {link.StandardOutput.ReadToEnd();link.StandardError.ReadToEnd();link.WaitForExit();Check(link.ExitCode==0,"owned_junction_created");}
            Refused(()=>ControllerSourceClosure.Rebuild(junction,sources,refs,Profile,image,pdb),"PATH_REPARSE","reparse_snapshot_root");
            Refused(()=>ControllerSourceClosure.Rebuild(root,sources,[refs[0],refs[0]],Profile,image,pdb),"REFERENCE_ALIAS","duplicate_reference");
            Refused(()=>ControllerSourceClosure.Rebuild(root,sources,[new(image,HashFile(image))],Profile,image,pdb),"REFERENCE_ALIAS","self_reference");
            Refused(()=>ControllerSourceClosure.Rebuild(root,sources,refs,Profile with {Language=LanguageVersion.Preview},image,pdb),"PROFILE_UNSUPPORTED","preview_profile");
            Refused(()=>ControllerSourceClosure.Rebuild(root,sources,refs,Profile with {Defines=["FLAG","FLAG"]},image,pdb),"PROFILE_UNSUPPORTED","duplicate_define");
            Refused(()=>ControllerSourceClosure.Rebuild(root,sources,refs,Profile with {Optimization=OptimizationLevel.Debug},image,pdb),"REBUILD_MISMATCH","wrong_compiler_options");
            // A matching checksum or a new source label cannot bless stale IL.
            File.WriteAllText(a,A.Replace("Ok()","BadRequest()"),Utf8);
            var changed=new[]{sources[0] with {Sha256=HashFile(a)},sources[1]};
            Refused(()=>ControllerSourceClosure.Rebuild(root,changed,refs,Profile,image,pdb),"REBUILD_MISMATCH","source_alias_actual_checksum");
            File.WriteAllText(a,A,Utf8);
            File.WriteAllText(a,"\ufeff"+A,Utf8);
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {Sha256=HashFile(a)},sources[1]],refs,Profile,image,pdb),"SOURCE_ENCODING","bom_checksum_profile");
            File.WriteAllText(a,A.Replace("return Ok();","return CANARY_SOURCE_NOT_LOGGED();"),Utf8);
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {Sha256=HashFile(a)},sources[1]],refs,Profile,image,pdb),"COMPILER_DIAGNOSTICS","compiler_diagnostics_not_exported");
            File.WriteAllText(a,A,Utf8);
            foreach(var entry in new[]{(image,"pe"),(pdb,"pdb")}) {
                byte[] clean=File.ReadAllBytes(entry.Item1),bad=clean.ToArray();bad[^1]^=1;File.WriteAllBytes(entry.Item1,bad);
                Refused(()=>ControllerSourceClosure.Rebuild(root,sources,refs,Profile,image,pdb),"REBUILD_MISMATCH","changed_"+entry.Item2);
                File.WriteAllBytes(entry.Item1,clean);
            }
            using(var build=ControllerSourceClosure.Rebuild(root,sources,refs,Profile,image,pdb)) {
                string alias=Path.Combine(args[0],"alias.dll");byte[] bad=File.ReadAllBytes(image);bad[^1]^=1;File.WriteAllBytes(alias,bad);
                Refused(()=>build.LoadPinned(alias,pdb),"ARTIFACT_MISMATCH","load_artifact_substitution");
                Check(build.Live,"independent_closure_preserved_after_rejected_alias");
            }
            // Even matching rebuilt output does not grant a remapped source span.
            foreach(var remap in new[]{"#line 900 \"alien.cs\"\n", "#line (1, 1) - (1, 10) 1 \"alien.cs\"\n", "#pragma checksum \"alien.cs\" \"{8829d00f-11b8-4213-878b-770e8597ac16}\" \"00\"\n"}) {
                File.WriteAllText(a,remap+A,Utf8);
                Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {Sha256=HashFile(a)},sources[1]],refs,Profile,image,pdb),"SOURCE_REMAP","source_remap_rejected");
            }
            File.WriteAllText(a,A+"\nnamespace Other { class Generic { public void M<T>() {} } }",Utf8);
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {Sha256=HashFile(a)},sources[1]],refs,Profile,image,pdb),"METHOD_PROFILE","generic_method_profile");
            File.WriteAllText(a,A.Replace("public IActionResult Read()","public IActionResult Read(int i)" )+"\nnamespace Other { class Overloaded { public void M() {} public void M(int i) {} } }",Utf8);
            Refused(()=>ControllerSourceClosure.Rebuild(root,[sources[0] with {Sha256=HashFile(a)},sources[1]],refs,Profile,image,pdb),"METHOD_AMBIGUOUS","method_overload_ambiguity");
            File.WriteAllBytes(a,[0xff]);
            try {using var invalid=ControllerSourceClosure.Rebuild(root,[sources[0] with {Sha256=HashFile(a)},sources[1]],refs,Profile,image,pdb);Check(false,"invalid_utf8");}
            catch(InvalidOperationException e){Check(e.Message=="UNVERIFIED_RW_S2_SOURCE_SOURCE_ENCODING","invalid_utf8");}
            File.WriteAllText(a,A,Utf8);
            using(var fresh=ControllerSourceClosure.Rebuild(root,sources,refs,Profile,image,pdb)) {
                Refused(()=>fresh.LoadEntryPinned(image,pdb),"LOAD_PROFILE","library_cannot_be_entry");
                using var lease=fresh.LoadPinned(image,pdb);Check(lease.Subject(lease.Assembly.GetType("Proof.BankController")!.GetMethod("Read")!)!=null,"fresh_clean_after_all_refusals");
            }
            EntryTests.Run(args[0],refs,Check);
            DependencyTests.Run(args[0],refs,Check);
            HostLaunchTests.Run(args[0],Check);
            PinnedLaunchTests.Run(args[0],Check);
            ParentLaunchTests.Run(args[0],Check);
            Console.WriteLine(JsonSerializer.Serialize(new{state=failed==0?"PASS":"FAIL",passed,failed,failures,
                scope="PINNED_DISK_SOURCE_REBUILD",productCapability="DISABLED",confirmedClaims=0,wrongConfirmed=0}));return failed==0?0:1;
        } catch(Exception e) {
            Console.WriteLine(JsonSerializer.Serialize(new{state="FAIL",passed,failed=failed+1,failures,error=e.GetType().Name,code=e is InvalidOperationException?e.Message:null}));return 1;
        }
    }
}
