using System.Text;
using System.Security.Cryptography;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;
using Microsoft.CodeAnalysis.Text;
using Trace.RuntimeWitness.ControllerComposition;

static class CompilerReplayTests
{
    internal static void Run(string root,Action<bool,string> check)
    {
        Directory.CreateDirectory(root);
        var utf8=new UTF8Encoding(false,true);
        string controller=Path.Combine(root,"controller.cs"),generated=Path.Combine(root,"generated.cs"),link=Path.Combine(root,"sourcelink.json");
        string image=Path.Combine(root,"ReplayFixture.dll"),symbols=Path.ChangeExtension(image,".pdb");
        const string source="using Microsoft.AspNetCore.Mvc; public sealed class OriginalController:Controller { public IActionResult Create(){return new OkResult();} public IActionResult Create(int value){return new OkResult();} }";
        const string generatedSource="using Microsoft.AspNetCore.Mvc;\n#line 1 \"controller.cs\"\npublic sealed class GeneratedController:Controller { public IActionResult Create(){return new OkResult();} }\n#line default";
        File.WriteAllText(controller,source,utf8);File.WriteAllText(generated,generatedSource,Encoding.UTF8);File.WriteAllText(link,"{\"documents\":{}}",utf8);
        var references=((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator).Distinct().Order().ToArray();
        var args=new[]{"/target:library","/out:"+image,"/debug:portable","/optimize+","/deterministic+","/nullable:enable","/langversion:13.0",
            "/checksumalgorithm:SHA256","/embed:"+controller,"/sourcelink:"+link}.Concat(references.Select(p=>"/reference:"+p)).Append(controller).ToArray();
        var options=CSharpCommandLineParser.Default.Parse(args,root,null);
        using var originalStream=File.OpenRead(controller);
        var originalTree=CSharpSyntaxTree.ParseText(SourceText.From(originalStream,utf8,SourceHashAlgorithm.Sha256,canBeEmbedded:true),options.ParseOptions,controller);
        var generatedTree=CSharpSyntaxTree.ParseText(SourceText.From(generatedSource,Encoding.UTF8,SourceHashAlgorithm.Sha1),options.ParseOptions,generated);
        // Independent compiler baseline. No closure, admitted subject list,
        // expected PDB path extraction or replay adapter emits this candidate.
        var compilation=CSharpCompilation.Create("ReplayFixture",[originalTree,generatedTree],references.Select(p=>MetadataReference.CreateFromFile(p)),
            options.CompilationOptions.WithSourceReferenceResolver(new SourceFileResolver(options.SourcePaths,root,options.PathMap)).WithXmlReferenceResolver(new XmlFileResolver(root)));
        using(var pe=File.Create(image))using(var pdb=File.Create(symbols))using(var resource=compilation.CreateDefaultWin32Resources(true,false,null,null))using(var sourcelink=File.OpenRead(link)) {
            var emitted=compilation.Emit(pe,pdb,win32Resources:resource,sourceLinkStream:sourcelink,
                embeddedTexts:[EmbeddedText.FromSource(controller,originalTree.GetText()),EmbeddedText.FromSource(generated,generatedTree.GetText())],
                options:new EmitOptions(debugInformationFormat:DebugInformationFormat.PortablePdb,pdbFilePath:symbols));
            check(emitted.Success,"replay_independent_baseline_emits");
        }
        // Drop the independent source read pin before mutation negatives.
        originalStream.Dispose();
        string Hash(string file)=>Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file))).ToLowerInvariant();
        ControllerSourceInput[] sources=[new("controller.cs",Hash(controller))];
        var refs=references.Select(p=>new ControllerReferenceInput(p,Hash(p))).ToArray();
        var replay=new ControllerCompilerReplayProfile(root,args,[new("generated.cs",Hash(generated))],new(link,Hash(link)));
        var profile=new ControllerCompilerProfile("ReplayFixture",LanguageVersion.CSharp13,OptimizationLevel.Release,false,[],Replay:replay);
        ControllerSourceClosure Rebuild(ControllerCompilerProfile? selected=null,ControllerSourceInput[]? selectedSources=null,
            ControllerReferenceInput[]? selectedReferences=null)=>ControllerSourceClosure.Rebuild(root,selectedSources??sources,selectedReferences??refs,selected??profile,image,symbols);
        void Reject(string code,string name,ControllerCompilerProfile? selected=null,ControllerSourceInput[]? selectedSources=null,ControllerReferenceInput[]? selectedReferences=null) {
            try {using var accepted=Rebuild(selected,selectedSources,selectedReferences);check(false,name);}
            catch(InvalidOperationException error){check(error.Message=="UNVERIFIED_RW_S2_SOURCE_"+code,name);}
        }
        using(var closure=Rebuild())using(var lease=closure.LoadPinned(image,symbols)) {
            var original=lease.Assembly.GetType("OriginalController")!;
            var subjects=original.GetMethods().Where(m=>m.Name=="Create").Select(lease.Subject).ToArray();
            check(subjects.Length==2&&subjects.All(s=>s!=null)&&subjects.Select(s=>s!.Start).Distinct().Count()==2,"replay_exact_overload_subjects");
            check(subjects.All(s=>s!.Document=="controller.cs"&&s.Hash==sources[0].Sha256),"replay_relative_document_and_original_sha256");
            check(lease.Subject(lease.Assembly.GetType("GeneratedController")!.GetMethod("Create")!)==null,"generated_remapped_controller_cannot_claim_original_source");
            try{using var write=File.Open(controller,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);check(false,"replay_original_source_pinned");}
            catch(IOException){check(true,"replay_original_source_pinned");}
            try{using var write=File.Open(generated,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);check(false,"replay_generated_source_pinned");}
            catch(IOException){check(true,"replay_generated_source_pinned");}
        }
        foreach(string forbidden in new[]{"@missing.rsp","/ruleset:missing.ruleset","/win32res:missing.res","/pathmap:a=b"})
            Reject("COMPILER_REPLAY_PROFILE","replay_forbidden_file_option_"+forbidden.Split(':')[0],profile with{Replay=replay with{Arguments=args.Append(forbidden).ToArray()}});
        Reject("COMPILER_REPLAY_PROFILE","replay_null_argument",profile with{Replay=replay with{Arguments=[null!]}});
        Reject("COMPILER_REPLAY_PROFILE","replay_missing_argument_snapshot",profile with{Replay=replay with{Arguments=[]}});
        Reject("COMPILER_REPLAY_PROFILE","replay_foreign_compiler_directory",profile with{Replay=replay with{Directory=Path.GetPathRoot(root)!}});
        Reject("REFERENCE_ALIAS","replay_foreign_reference_selection",selectedReferences:refs.Select((r,i)=>i==0?r with{File=refs[1].File}:r).ToArray());
        Reject("SOURCE_PATH","replay_duplicate_generated_original",profile with{Replay=replay with{Generated=[sources[0]]}});
        Reject("SOURCE_PATH","replay_generated_parent_path",profile with{Replay=replay with{Generated=[new("../generated.cs",Hash(generated))]}});
        Reject("COMPILER_REPLAY_PROFILE","replay_foreign_sourcelink_selection",profile with{Replay=replay with{SourceLink=new(controller,Hash(controller))}});
        Reject("INPUT_HASH","replay_sourcelink_hash_mismatch",profile with{Replay=replay with{SourceLink=replay.SourceLink! with{Sha256=new string('0',64)}}});
        File.WriteAllText(generated,generatedSource+"\n// changed",Encoding.UTF8);
        Reject("INPUT_HASH","replay_changed_generated_bytes");
        Reject("REBUILD_MISMATCH","replay_repinned_generated_bytes_still_fail_exact_pdb",profile with{Replay=replay with{Generated=[new("generated.cs",Hash(generated))]}});
        File.WriteAllText(generated,generatedSource,Encoding.UTF8);
        File.WriteAllText(controller,"#line 1 \"generated.cs\"\n"+source,utf8);
        Reject("SOURCE_REMAP","replay_original_source_remap_forbidden",selectedSources:[new("controller.cs",Hash(controller))]);
        File.WriteAllText(controller,source,utf8);
        byte[] originalPe=File.ReadAllBytes(image),originalPdb=File.ReadAllBytes(symbols);
        var modifiedPe=originalPe.ToArray();modifiedPe[^1]^=1;File.WriteAllBytes(image,modifiedPe);
        Reject("REBUILD_MISMATCH","replay_changed_pe_even_with_original_sources");File.WriteAllBytes(image,originalPe);
        var modifiedPdb=originalPdb.ToArray();modifiedPdb[^1]^=1;File.WriteAllBytes(symbols,modifiedPdb);
        Reject("REBUILD_MISMATCH","replay_changed_pdb_even_with_original_sources");File.WriteAllBytes(symbols,originalPdb);
        // The recipe takes its own input copies, before caller mutation.
        var mutableArgs=args.ToArray();var mutableGenerated=replay.Generated.ToArray();
        var recipe=new ControllerApplicationRecipe(root,sources,refs,profile with{Replay=replay with{Arguments=mutableArgs,Generated=mutableGenerated}},image,symbols,[]);
        mutableArgs[0]="@missing.rsp";mutableGenerated[0]=new("missing.cs",new string('0',64));
        using(var closure=recipe.Rebuild())check(closure.Live,"replay_recipe_deep_copies_nested_inputs");
        using(var closure=Rebuild(profile with{Replay=replay with{Arguments=args.Append("/analyzer:missing-never-executed.dll").ToArray()}}))
            check(closure.Live,"replay_never_executes_or_opens_analyzers");
    }
}
