using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Text;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Text;
using Trace.RuntimeWitness.ControllerComposition;

// Input experiment only; cannot mint a source lease or application authority.
static class CompilerReplayDiagnostic
{
    internal static int Run(string directory)
    {
        using var selection=JsonDocument.Parse(File.ReadAllBytes(Path.Combine(directory,"selection.json")));
        string Selected(string name)=>selection.RootElement.GetProperty(name).GetString()!;
        using var snapshot=JsonDocument.Parse(File.ReadAllBytes(Path.Combine(directory,"snapshot.json")));
        var items=snapshot.RootElement.GetProperty("Items");
        var arguments=items.GetProperty("CscCommandLineArgs").EnumerateArray().Select(i=>i.GetProperty("Identity").GetString()!).ToArray();
        var command=CSharpCommandLineParser.Default.Parse(arguments,Selected("projectDirectory"),null);
        if(command.Errors.Any(e=>e.Severity==DiagnosticSeverity.Error))throw new InvalidOperationException("REPLAY_ARGUMENTS");
        SyntaxTree Tree(string file,string path) {
            using var stream=File.OpenRead(file);
            return CSharpSyntaxTree.ParseText(SourceText.From(stream,Encoding.UTF8,command.ChecksumAlgorithm,canBeEmbedded:true),command.ParseOptions,path);
        }
        var trees=command.SourceFiles.Select(s=>Tree(s.Path,s.Path)).ToList();
        var actual=File.ReadAllBytes(Selected("image"));var actualPdb=File.ReadAllBytes(Path.ChangeExtension(Selected("image"),".pdb"));
        using var documentOrder=MetadataReaderProvider.FromPortablePdbStream(new MemoryStream(actualPdb));var dm=documentOrder.GetMetadataReader();
        var positions=dm.Documents.Select((h,i)=>(path:dm.GetString(dm.GetDocument(h).Name),index:i)).ToDictionary(p=>p.path,p=>p.index);
        var generated=Directory.GetFiles(Selected("generated"),"*.cs",SearchOption.AllDirectories).OrderBy(f=>positions[f]).ToArray();
        foreach(var file in generated)trees.Add(CSharpSyntaxTree.ParseText(SourceText.From(File.ReadAllText(file),Encoding.UTF8,SourceHashAlgorithm.Sha1),command.ParseOptions,file));
        var references=command.MetadataReferences.Select(r=>MetadataReference.CreateFromFile(r.Reference,r.Properties));
        var options=command.CompilationOptions.WithSourceReferenceResolver(new SourceFileResolver(command.SourcePaths,command.BaseDirectory,command.PathMap))
            .WithXmlReferenceResolver(new XmlFileResolver(command.BaseDirectory));
        var compilation=CSharpCompilation.Create(command.CompilationName,trees,references,options);
        using var pe=new MemoryStream();using var pdb=new MemoryStream();
        using var resources=compilation.CreateDefaultWin32Resources(true,false,null,null);
        using var sourceLink=command.SourceLink==null?null:File.OpenRead(command.SourceLink);
        using var actualReader=new PEReader(new MemoryStream(actual));
        var codeView=actualReader.ReadDebugDirectory().Single(e=>e.Type==DebugDirectoryEntryType.CodeView);
        var pdbFilePath=actualReader.ReadCodeViewDebugDirectoryData(codeView).Path;
        var embedded=trees.Where(t=>command.EmbeddedFiles.Any(f=>f.Path==t.FilePath)||generated.Contains(t.FilePath)).Select(t=>EmbeddedText.FromSource(t.FilePath,t.GetText()));
        var emitted=compilation.Emit(pe,pdb,win32Resources:resources,sourceLinkStream:sourceLink,embeddedTexts:embedded,
            options:command.EmitOptions.WithPdbFilePath(pdbFilePath));
        var errors=emitted.Diagnostics.Where(d=>d.Severity==DiagnosticSeverity.Error).Select(d=>d.Id).Distinct().ToArray();
        if(!emitted.Success){Console.WriteLine(JsonSerializer.Serialize(new{state="EMIT_FAILED",errors,claims=0}));return 1;}
        HashSet<string> Types(byte[] data){using var r=new PEReader(new MemoryStream(data));var md=r.GetMetadataReader();return md.TypeDefinitions.Select(h=>md.GetTypeDefinition(h)).Select(t=>md.GetString(t.Namespace)+"."+md.GetString(t.Name)).ToHashSet();}
        using var ap=MetadataReaderProvider.FromPortablePdbStream(new MemoryStream(actualPdb));var am=ap.GetMetadataReader();
        using var bp=MetadataReaderProvider.FromPortablePdbStream(new MemoryStream(pdb.ToArray()));var bm=bp.GetMetadataReader();
        var docs=am.Documents.Select(h=>am.GetString(am.GetDocument(h).Name)).ToHashSet();
        var rebuiltDocs=bm.Documents.Select(h=>bm.GetString(bm.GetDocument(h).Name)).ToHashSet();
        var actualHash=am.Documents.ToDictionary(h=>am.GetString(am.GetDocument(h).Name),h=>Convert.ToHexString(am.GetBlobBytes(am.GetDocument(h).Hash)));
        int documentHashMismatch=bm.Documents.Count(h=>actualHash[bm.GetString(bm.GetDocument(h).Name)]!=Convert.ToHexString(bm.GetBlobBytes(bm.GetDocument(h).Hash)));
        var genDocument=am.GetDocument(am.Documents.First(h=>generated.Contains(am.GetString(am.GetDocument(h).Name))));
        var genRebuiltDocument=bm.GetDocument(bm.Documents.First(h=>generated.Contains(bm.GetString(bm.GetDocument(h).Name))));
        object[] Debug(MetadataReader md)=>md.CustomDebugInformation.Select(h=>md.GetCustomDebugInformation(h)).Select(d=>(object)new{
            parent=System.Reflection.Metadata.Ecma335.MetadataTokens.GetToken(d.Parent),kind=md.GetGuid(d.Kind),data=Convert.ToBase64String(md.GetBlobBytes(d.Value))}).ToArray();
        File.WriteAllText(Path.Combine(directory,"debug-difference.json"),JsonSerializer.Serialize(new{actual=Debug(am),rebuilt=Debug(bm)}));
        File.WriteAllText(Path.Combine(directory,"document-difference.json"),JsonSerializer.Serialize(new{actual=docs.Except(rebuiltDocs),rebuilt=rebuiltDocs.Except(docs)}));
        File.WriteAllBytes(Path.Combine(directory,"rebuilt.dll"),pe.ToArray());File.WriteAllBytes(Path.Combine(directory,"rebuilt.pdb"),pdb.ToArray());
        var originalInputs=command.SourceFiles.Select(s=>new ControllerSourceInput(Path.GetRelativePath(Selected("root"),s.Path).Replace('\\','/'),ControllerApplicationRecipeInput.Pin(s.Path).Sha256)).ToArray();
        var referenceInputs=items.GetProperty("ReferencePath").EnumerateArray().Select(i=>i.GetProperty("FullPath").GetString()!)
            .Select(f=>new ControllerReferenceInput(f,ControllerApplicationRecipeInput.Pin(f).Sha256)).ToArray();
        var generatedInputs=generated.Select(f=>new ControllerSourceInput(Path.GetRelativePath(Selected("root"),f).Replace('\\','/'),ControllerApplicationRecipeInput.Pin(f).Sha256)).ToArray();
        var profile=new ControllerCompilerProfile(command.CompilationName,command.ParseOptions.LanguageVersion,command.CompilationOptions.OptimizationLevel,
            command.CompilationOptions.AllowUnsafe,command.ParseOptions.PreprocessorSymbolNames.ToArray(),Output:command.CompilationOptions.OutputKind,
            Replay:new(Selected("projectDirectory"),arguments,generatedInputs,command.SourceLink==null?null:ControllerApplicationRecipeInput.Pin(command.SourceLink)));
        string productRebuildCode="PRODUCT_REBUILD_EXACT";
        try {using var closure=ControllerSourceClosure.Rebuild(Selected("root"),originalInputs,referenceInputs,profile,Selected("image"),Path.ChangeExtension(Selected("image"),".pdb"));}
        catch(InvalidOperationException error){productRebuildCode=error.Message;}
        Console.WriteLine(JsonSerializer.Serialize(new{state="REPLAYED",authority="NONE",claims=0,generated=generated.Length,
            peEqual=actual.AsSpan().SequenceEqual(pe.ToArray()),pdbEqual=actualPdb.AsSpan().SequenceEqual(pdb.ToArray()),productRebuildCode,
            generatedHashAlgorithm=am.GetGuid(genDocument.HashAlgorithm),rebuiltHashAlgorithm=bm.GetGuid(genRebuiltDocument.HashAlgorithm),
            missingTypes=Types(actual).Except(Types(pe.ToArray())).Count(),documentHashMismatch,actualDocuments=docs.Count,rebuiltDocuments=rebuiltDocs.Count,
            sharedDocuments=docs.Intersect(rebuiltDocs).Count()}));return 0;
    }
}
