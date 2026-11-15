using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Runtime.Loader;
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
    const string Source="""
    using System.Threading.Tasks;
    using Microsoft.AspNetCore.Mvc;
    public sealed class OverloadController:Controller {
        public IActionResult Create() { return new OkResult(); }
        public IActionResult Create(int value) { return new OkResult(); }
        public IActionResult Create(string value) { return new OkResult(); }
        public async Task<IActionResult> Save() { await Task.Yield(); return new OkResult(); }
        public async Task<IActionResult> Save(int value) { await Task.Yield(); return new OkResult(); }
        public IActionResult Shapes(int[] values,ref long value) { return new OkResult(); }
    }
    """;
    static int passed,failed;static readonly List<string> failures=[];
    static void Check(bool value,string name){if(value)passed++;else{failed++;failures.Add(name);}}
    static string Hash(byte[] bytes)=>Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    static int Main(string[] args)
    {
        if(args.Length==2&&args[0]=="--diagnose-build")return CompilerReplayDiagnostic.Run(args[1]);
        if(args.Length==2&&args[0]=="--diagnose-recipe")return DiagnoseRecipe(args[1]);
        string root=Path.GetFullPath(args[0]);Directory.CreateDirectory(root);
        var utf8=new UTF8Encoding(false,true);
        var paths=((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator).Distinct().Order().ToArray();
        var references=paths.Select(p=>MetadataReference.CreateFromImage(File.ReadAllBytes(p))).ToArray();
        var tree=CSharpSyntaxTree.ParseText(SourceText.From(Source,utf8,SourceHashAlgorithm.Sha256),
            new CSharpParseOptions(LanguageVersion.CSharp13),"controller.cs");
        var compilation=CSharpCompilation.Create("OverloadFixture",[tree],references,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary,optimizationLevel:OptimizationLevel.Release,deterministic:true));
        using var pe=new MemoryStream();using var pdb=new MemoryStream();
        Check(compilation.Emit(pe,pdb,options:new EmitOptions(debugInformationFormat:DebugInformationFormat.PortablePdb,pdbFilePath:"controller.pdb")).Success,"emit");
        byte[] image=pe.ToArray(),symbols=pdb.ToArray();
        string imagePath=Path.Combine(root,"controller.dll"),pdbPath=Path.Combine(root,"controller.pdb");
        File.WriteAllBytes(imagePath,image);File.WriteAllBytes(pdbPath,symbols);
        File.WriteAllText(Path.Combine(root,"controller.cs"),Source,utf8);
        var inputs=paths.Select(p=>new ControllerReferenceInput(p,Hash(File.ReadAllBytes(p)),false)).ToArray();
        var profile=new ControllerCompilerProfile("OverloadFixture",LanguageVersion.CSharp13,OptimizationLevel.Release,false,[],"controller.pdb");
        using var closure=ControllerSourceClosure.Rebuild(root,[new("controller.cs",Hash(utf8.GetBytes(Source)))],inputs,profile,imagePath,pdbPath);
        using var source=closure.LoadPinned(imagePath,pdbPath);
        var methods=source.Assembly.GetType("OverloadController")!.GetMethods(BindingFlags.Public|BindingFlags.Instance|BindingFlags.DeclaredOnly);
        var creates=methods.Where(m=>m.Name=="Create").OrderBy(m=>m.GetParameters().Length).ToArray();
        Check(creates.Length==3,"three_same_name_overloads");
        foreach(var method in methods) {
            var subject=source.Subject(method)??source.AsyncSubject(method)?.Source;
            Check(subject!=null,"exact_subject_"+method.MetadataToken);
            if(subject!=null)Check(Source.Substring(subject.Start,subject.Length).StartsWith("public ",StringComparison.Ordinal),"method_span_"+method.MetadataToken);
        }
        Check(creates.Select(m=>source.Subject(m)!.Start).Distinct().Count()==3,"distinct_overload_spans");
        var facts=ControllerMethodSources.Bind(compilation,image);
        var first=facts[creates[0].MetadataToken];var second=facts[creates[1].MetadataToken];
        void Negative(ControllerMethodSource substituted,string name) {
            var tampered=new Dictionary<int,ControllerMethodSource>(facts){[creates[0].MetadataToken]=substituted};
            using var invalid=new ControllerSourceLease(closure,new FileStream(imagePath,FileMode.Open,FileAccess.Read,FileShare.Read),
                new FileStream(pdbPath,FileMode.Open,FileAccess.Read,FileShare.Read),source.Assembly,tampered,symbols,image);
            Check(invalid.Subject(creates[0])==null,name);
            Check(invalid.Subject(creates[1])!=null,name+"_unaffected_overload");
        }
        Negative(first with{Source=second.Source,Start=second.Start,End=second.End},"same_name_foreign_overload_span");
        Negative(first with{Token=second.Token},"same_signature_different_token");
        Negative(first with{Signature=second.Signature},"same_token_different_full_signature");
        Negative(first with{End=first.Start},"truncated_source_span");
        var saves=methods.Where(m=>m.Name=="Save").OrderBy(m=>m.GetParameters().Length).ToArray();
        var save=facts[saves[0].MetadataToken];var otherSave=facts[saves[1].MetadataToken];
        void AsyncNegative(ControllerMethodSource substituted,string name) {
            var tampered=new Dictionary<int,ControllerMethodSource>(facts){[saves[0].MetadataToken]=substituted};
            using var invalid=new ControllerSourceLease(closure,new FileStream(imagePath,FileMode.Open,FileAccess.Read,FileShare.Read),
                new FileStream(pdbPath,FileMode.Open,FileAccess.Read,FileShare.Read),source.Assembly,tampered,symbols,image);
            Check(invalid.AsyncSubject(saves[0])==null,name);
            Check(invalid.AsyncSubject(saves[1])!=null,name+"_unaffected_overload");
        }
        AsyncNegative(save with{Source=otherSave.Source,Start=otherSave.Start,End=otherSave.End},"async_foreign_overload_span");
        AsyncNegative(save with{Token=otherSave.Token},"async_same_signature_foreign_kickoff_token");
        AsyncNegative(save with{Token=source.AsyncSubject(saves[0])!.MoveNextToken},"async_body_token_cannot_replace_kickoff");
        // A method from another loaded module cannot inherit a valid token.
        using var foreignPe=new MemoryStream(image,false);using var foreignPdb=new MemoryStream(symbols,false);
        var foreign=new AssemblyLoadContext(null,false).LoadFromStream(foreignPe,foreignPdb).GetType("OverloadController")!.GetMethod("Create",Type.EmptyTypes)!;
        Check(foreign.MetadataToken==creates[0].MetadataToken&&source.Subject(foreign)==null,"same_token_foreign_loaded_module");
        var modified=image.ToArray();modified[^1]^=1;File.WriteAllBytes(Path.Combine(root,"changed.dll"),modified);
        try{using var invalid=closure.LoadPinned(Path.Combine(root,"changed.dll"),pdbPath);Check(false,"changed_pe_rejected");}
        catch(InvalidOperationException error){Check(error.Message=="UNVERIFIED_RW_S2_SOURCE_ARTIFACT_MISMATCH","changed_pe_rejected");}
        var changedSymbols=symbols.ToArray();changedSymbols[^1]^=1;File.WriteAllBytes(Path.Combine(root,"changed.pdb"),changedSymbols);
        try{using var invalid=closure.LoadPinned(imagePath,Path.Combine(root,"changed.pdb"));Check(false,"changed_pdb_rejected");}
        catch(InvalidOperationException error){Check(error.Message=="UNVERIFIED_RW_S2_SOURCE_ARTIFACT_MISMATCH","changed_pdb_rejected");}
        source.Dispose();Check(source.Subject(creates[0])==null,"closed_source_revoked");
        CompilerReplayTests.Run(Path.Combine(root,"replay"),Check);
        var summary=new{passed,failed,wrongConfirmed=failed,confirmedClaims=0,scope="COMPILER_SOURCE_PREREQUISITE",failures};
        Console.WriteLine(JsonSerializer.Serialize(summary));return failed==0?0:1;
    }
    // Read-only comparator of operator inputs and compiler output. Counts and
    // hashes diagnose missing closure; they have no application authority.
    static int DiagnoseRecipe(string file)
    {
        using var input=ControllerApplicationRecipeInput.Open(Path.GetFullPath(file));
        var manifest=JsonSerializer.Deserialize<ControllerApplicationRecipeInput.Manifest>(File.ReadAllBytes(file))!;
        var trees=manifest.Sources.Select(s=>CSharpSyntaxTree.ParseText(SourceText.From(File.ReadAllText(Path.Combine(manifest.Root,s.File)),
            new UTF8Encoding(false,true),SourceHashAlgorithm.Sha256),new CSharpParseOptions(manifest.Profile.Language,
                preprocessorSymbols:manifest.Profile.Defines),s.File));
        var references=manifest.References.Select(r=>MetadataReference.CreateFromImage(File.ReadAllBytes(r.File),filePath:r.IncludeCompilerPath?r.File:null));
        var compilation=CSharpCompilation.Create(manifest.Profile.AssemblyName,trees,references,
            new CSharpCompilationOptions(manifest.Profile.Output,optimizationLevel:manifest.Profile.Optimization,
                allowUnsafe:manifest.Profile.AllowUnsafe,deterministic:true));
        using var pe=new MemoryStream();using var pdb=new MemoryStream();
        var emitted=compilation.Emit(pe,pdb,options:new EmitOptions(debugInformationFormat:DebugInformationFormat.PortablePdb,
            pdbFilePath:manifest.Profile.PdbFile??manifest.Profile.AssemblyName+".pdb"));
        if(!emitted.Success)throw new InvalidOperationException("RECIPE_DIAGNOSTIC_EMIT_FAILED");
        var expected=File.ReadAllBytes(manifest.Image);var expectedSymbols=File.ReadAllBytes(manifest.Symbols);
        HashSet<string> Types(byte[] bytes){using var reader=new PEReader(new MemoryStream(bytes,false));var md=reader.GetMetadataReader();
            return md.TypeDefinitions.Select(h=>md.GetTypeDefinition(h)).Select(t=>md.GetString(t.Namespace)+"."+md.GetString(t.Name)).ToHashSet(StringComparer.Ordinal);}
        HashSet<string> Documents(byte[] bytes){using var provider=MetadataReaderProvider.FromPortablePdbStream(new MemoryStream(bytes,false));
            var reader=provider.GetMetadataReader();return reader.Documents.Select(h=>reader.GetString(reader.GetDocument(h).Name)).ToHashSet(StringComparer.Ordinal);}
        var actualTypes=Types(expected);var rebuiltTypes=Types(pe.ToArray());
        var missing=actualTypes.Except(rebuiltTypes).ToArray();
        var documents=Documents(expectedSymbols);var rebuiltDocuments=Documents(pdb.ToArray());
        int candidateMethodSubjects=0;string methodIdentityCode="REBUILT_CANDIDATE_METHOD_IDENTITY_MATCH";
        try{candidateMethodSubjects=ControllerMethodSources.Bind(compilation,pe.ToArray()).Count;}
        catch(InvalidOperationException error) when(error.Message is "UNVERIFIED_RW_S2_SOURCE_METHOD_IDENTITY" or
            "UNVERIFIED_RW_S2_SOURCE_METHOD_PROFILE" or "UNVERIFIED_RW_S2_SOURCE_METHOD_AMBIGUOUS") {methodIdentityCode=error.Message;}
        Console.WriteLine(JsonSerializer.Serialize(new{scope="INPUT_ONLY_REBUILD_COMPARATOR",authority="NONE",confirmedClaims=0,
            candidateMethodSubjects,methodIdentityCode,
            peEqual=expected.AsSpan().SequenceEqual(pe.ToArray()),pdbEqual=expectedSymbols.AsSpan().SequenceEqual(pdb.ToArray()),
            actualTypes=actualTypes.Count,rebuiltTypes=rebuiltTypes.Count,missingTypes=missing.Length,
            missingRazorTypes=missing.Count(n=>n.StartsWith("AspNetCoreGeneratedDocument.",StringComparison.Ordinal)),
            missingRefitTypes=missing.Count(n=>n.Contains("Refit",StringComparison.Ordinal)),
            actualDocuments=documents.Count,rebuiltDocuments=rebuiltDocuments.Count,sharedDocuments=documents.Intersect(rebuiltDocuments).Count(),
            actualPeSha256=Hash(expected),rebuiltPeSha256=Hash(pe.ToArray()),actualPdbSha256=Hash(expectedSymbols),rebuiltPdbSha256=Hash(pdb.ToArray())}));
        return 0;
    }
}
