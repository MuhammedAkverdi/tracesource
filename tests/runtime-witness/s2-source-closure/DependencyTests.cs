using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;
using Microsoft.CodeAnalysis.Text;
using Trace.RuntimeWitness.ControllerComposition;

static class DependencyTests
{
    static int sequence;
    static readonly UTF8Encoding Utf8=new(false,true);
    static string Hash(string file)=>Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file))).ToLowerInvariant();
    sealed record Fixture(ControllerSourceClosure Build,string Image,string Pdb,string A,string B,ControllerRuntimeInput[] Runtime);
    static Fixture Build(string output,ControllerReferenceInput[] references,bool pinvoke=false)
    {
        string suffix=(++sequence).ToString(),root=Path.Combine(output,"Dependencies"+suffix);Directory.CreateDirectory(root);
        string aName="ProviderA"+suffix,bName="ProviderB"+suffix,name="DependentEntry"+suffix;
        string Emit(string assembly,string text,OutputKind kind,IEnumerable<MetadataReference> refs) {
            string file=Path.Combine(root,assembly+".dll");
            var tree=CSharpSyntaxTree.ParseText(SourceText.From(text,Utf8,SourceHashAlgorithm.Sha256),new CSharpParseOptions(LanguageVersion.CSharp12),"Entry.cs");
            var compiler=CSharpCompilation.Create(assembly,[tree],refs,new CSharpCompilationOptions(kind,optimizationLevel:OptimizationLevel.Release,deterministic:true));
            using var image=File.Create(file);using var pdb=File.Create(Path.ChangeExtension(file,".pdb"));
            if(!compiler.Emit(image,pdb,options:new EmitOptions(debugInformationFormat:DebugInformationFormat.PortablePdb,pdbFilePath:assembly+".pdb")).Success)
                throw new InvalidOperationException("DEPENDENCY_FIXTURE_EMIT_FAILED");
            return file;
        }
        var metadata=references.Select(r=>MetadataReference.CreateFromFile(r.File)).ToArray();
        string b=Emit(bName,"public static class B {public static int Read(){return 63;}"+
            (pinvoke?"[System.Runtime.InteropServices.DllImport(\"kernel32.dll\")] public static extern int External();":"")+"}",OutputKind.DynamicallyLinkedLibrary,metadata);
        string a=Emit(aName,"public static class A {public static int Read(){return B.Read();}}",OutputKind.DynamicallyLinkedLibrary,metadata.Append(MetadataReference.CreateFromFile(b)));
        const string source="using Microsoft.AspNetCore.Mvc; public sealed class BankController:ControllerBase { public IActionResult Read(){return Ok(A.Read());} } public static class Start { public static int Main(){new BankController().Read();return A.Read();} }";
        string image=Emit(name,source,OutputKind.ConsoleApplication,metadata.Append(MetadataReference.CreateFromFile(a)));
        string path=Path.Combine(root,"Entry.cs");File.WriteAllText(path,source,Utf8);
        var compilerRefs=references.Append(new(a,Hash(a))).ToArray();
        var build=ControllerSourceClosure.Rebuild(root,[new("Entry.cs",Hash(path))],compilerRefs,
            new(name,LanguageVersion.CSharp12,OptimizationLevel.Release,false,[],Output:OutputKind.ConsoleApplication),image,Path.ChangeExtension(image,".pdb"));
        var runtime=references.Select(r=>new ControllerRuntimeInput(AssemblyName.GetAssemblyName(r.File).Name!,r.File,r.Sha256))
            .Append(new(aName,a,Hash(a))).Append(new(bName,b,Hash(b))).ToArray();
        return new(build,image,Path.ChangeExtension(image,".pdb"),a,b,runtime);
    }
    static void Refused(Action action,string expected,string label,Action<bool,string> check)
    {
        try {action();check(false,label);}catch(InvalidOperationException e){check(e.Message=="UNVERIFIED_RW_S2_DEPENDENCY_"+expected,label);}
    }
    internal static void Run(string output,ControllerReferenceInput[] references,Action<bool,string> check)
    {
        foreach(string mode in new[]{"clean","missing-direct","missing-transitive","wrong-hash","wrong-identity","duplicate","relative","uppercase","preloaded","private-pinvoke","framework-copy","dependency-close","build-close","pin-unlock"}) {
            var fixture=Build(output,references,mode=="private-pinvoke");using var build=fixture.Build;var runtime=fixture.Runtime;
            string a=Path.GetFileNameWithoutExtension(fixture.A),b=Path.GetFileNameWithoutExtension(fixture.B);
            if(mode=="missing-direct")runtime=runtime.Where(r=>r.Name!=a).ToArray();
            if(mode=="missing-transitive")runtime=runtime.Where(r=>r.Name!=b).ToArray();
            if(mode=="wrong-hash")runtime=runtime.Select(r=>r.Name==b?r with {Sha256=new string('0',64)}:r).ToArray();
            if(mode=="wrong-identity")runtime=runtime.Select(r=>r.Name==b?r with {File=fixture.A,Sha256=Hash(fixture.A)}:r).ToArray();
            if(mode=="duplicate")runtime=runtime.Append(runtime.Single(r=>r.Name==b)).ToArray();
            if(mode=="relative")runtime=runtime.Select(r=>r.Name==b?r with {File=Path.GetFileName(fixture.B)}:r).ToArray();
            if(mode=="uppercase")runtime=runtime.Select(r=>r.Name==b?r with {Sha256=r.Sha256.ToUpperInvariant()}:r).ToArray();
            if(mode=="preloaded") {using var code=File.OpenRead(fixture.B);AssemblyLoadContext.Default.LoadFromStream(code);}
            if(mode=="framework-copy") {
                string file=Path.Combine(Path.GetDirectoryName(fixture.B)!,"copied-corelib.dll");File.Copy(typeof(object).Assembly.Location,file);
                runtime=runtime.Select(r=>r.Name==typeof(object).Assembly.GetName().Name?r with {File=file}:r).ToArray();
                using var reader=new System.Reflection.PortableExecutable.PEReader(File.OpenRead(file));
                check((reader.PEHeaders.CorHeader!.Flags&System.Reflection.PortableExecutable.CorFlags.ILOnly)==0,"independent_clr9_corelib_native_profile_oracle");
            }
            if(mode is not ("clean" or "dependency-close" or "build-close" or "pin-unlock")) {
                string expected=mode switch {"missing-direct" or "missing-transitive"=>"MISSING","wrong-hash"=>"HASH",
                    "wrong-identity"=>"IDENTITY","duplicate"=>"INPUT_ALIAS","preloaded"=>"PRELOADED",
                    "private-pinvoke"=>"PRIVATE_PINVOKE_PROFILE","framework-copy"=>"NATIVE_PROFILE",_=>"INPUT"};
                Refused(()=>{using var rejected=build.LoadEntryPinned(fixture.Image,fixture.Pdb,runtime);},expected,"dependency_refused_"+mode,check);
                check(!AssemblyLoadContext.Default.Assemblies.Any(x=>x.GetName().Name==Path.GetFileNameWithoutExtension(fixture.Image)),"dependency_refusal_never_loads_entry_"+mode);
                continue;
            }
            if(mode=="clean") {
                string bad=Path.Combine(Path.GetDirectoryName(fixture.Pdb)!,"bad.pdb");byte[] bytes=File.ReadAllBytes(fixture.Pdb);bytes[^1]^=1;File.WriteAllBytes(bad,bytes);
                try {using var rejected=build.LoadEntryPinned(fixture.Image,bad,runtime);check(false,"dependency_bad_pdb_refused_before_load");}
                catch(InvalidOperationException e){check(e.Message=="UNVERIFIED_RW_S2_SOURCE_ARTIFACT_MISMATCH","dependency_bad_pdb_refused_before_load");}
                check(!AssemblyLoadContext.Default.Assemblies.Any(x=>x.GetName().Name==a||x.GetName().Name==b),"dependency_bad_pdb_does_not_poison_fresh_load");
            }
            using var entry=build.LoadEntryPinned(fixture.Image,fixture.Pdb,runtime);var source=(IControllerSourceLease)entry;
            var method=entry.Assembly.GetType("BankController")!.GetMethod("Read")!;
            check(entry.Live&&entry.Dependencies!.Live&&source.Subject(method)==null,"dependency_live_before_entry_"+mode);
            check(entry.RunAsync([]).Result.ExitCode==63,"dependency_actual_transitive_execution_"+mode);
            check(source.Subject(method)?.Document=="Entry.cs","dependency_source_after_actual_entry_"+mode);
            using(var code=File.OpenRead(fixture.B)) {
                var foreign=new AssemblyLoadContext(null).LoadFromStream(code);
                check(AssemblyLoadContext.GetLoadContext(foreign)!=AssemblyLoadContext.Default&&entry.Live,"dependency_foreign_context_preserves_independent_entry_"+mode);
            }
            try {using var write=new FileStream(fixture.B,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);check(false,"dependency_transitive_pin_retained_"+mode);}
            catch(IOException){check(true,"dependency_transitive_pin_retained_"+mode);}
            if(mode=="dependency-close")entry.Dependencies!.Dispose();
            if(mode=="build-close")build.Dispose();
            if(mode is "dependency-close" or "build-close") {
                check(!entry.Live&&source.Subject(method)==null,"dependency_lifetime_revokes_source_"+mode);
                check(entry.RunAsync([]).Result.Code=="UNVERIFIED_RW_S2_SOURCE_ENTRY_CLOSED","dependency_closed_never_reexecutes_"+mode);
            }
            if(mode=="pin-unlock") {
                entry.Dispose();
                using var write=new FileStream(fixture.B,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);
                check(write.CanWrite&&!entry.Live,"dependency_dispose_releases_owned_runtime_pins");
            }
        }
        // Fresh-clean after all refusals; separate names/process-local modules.
        var fresh=Build(output,references);using var freshBuild=fresh.Build;
        using var freshEntry=freshBuild.LoadEntryPinned(fresh.Image,fresh.Pdb,fresh.Runtime);
        check(freshEntry.RunAsync([]).Result.ExitCode==63&&freshEntry.Live,"dependency_fresh_clean_after_all_refusals");
    }
}
