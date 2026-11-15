using System.Reflection;
using System.Reflection.Metadata;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Trace.RuntimeWitness.ControllerComposition;

// An owned build snapshot selects inputs only. The bootstrap independently
// rebuilds exact PE/PDB bytes; MSBuild items and generated outputs are not proof.
internal static class ApplicationRecipeCapture
{
    internal static string Create(string root, string snapshot, string image, string destination)
    {
        root=Path.GetFullPath(root);image=Path.GetFullPath(image);destination=Path.GetFullPath(destination);
        using var document=JsonDocument.Parse(File.ReadAllBytes(snapshot));
        var items=document.RootElement.GetProperty("Items");
        var properties=document.RootElement.GetProperty("Properties");
        string Property(string name)=>properties.GetProperty(name).GetString()!;
        string[] Files(string name)=>items.GetProperty(name).EnumerateArray()
            .Select(item=>Path.GetFullPath(item.GetProperty("FullPath").GetString()!)).ToArray();
        var sources=Files("Compile").Select(file=>new ControllerSourceInput(
            Path.GetRelativePath(root,file).Replace('\\','/'),ControllerApplicationRecipeInput.Pin(file).Sha256)).ToArray();
        var references=Files("ReferencePath").Select(file=>new ControllerReferenceInput(
            file,ControllerApplicationRecipeInput.Pin(file).Sha256)).ToArray();
        // Paths are candidates, never a runtime selection certificate. Resolve
        // them in this capture process and pin the actual loaded module path.
        var runtimeFiles=((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator)
            .Concat(Directory.GetFiles(Path.GetDirectoryName(image)!,"*.dll")).Distinct(StringComparer.OrdinalIgnoreCase);
        var runtime=ControllerRuntimeCapture.Select(runtimeFiles,image);
        var language=Property("LangVersion") switch {"12.0"=>LanguageVersion.CSharp12,"13.0"=>LanguageVersion.CSharp13,
            _=>throw new InvalidOperationException("UNVERIFIED_RW_S2_RECIPE_CAPTURE_LANGUAGE")};
        var output=Property("OutputType") switch {"Exe"=>OutputKind.ConsoleApplication,"Library"=>OutputKind.DynamicallyLinkedLibrary,
            _=>throw new InvalidOperationException("UNVERIFIED_RW_S2_RECIPE_CAPTURE_OUTPUT")};
        var profile=new ControllerCompilerProfile(Property("AssemblyName"),language,
            bool.Parse(Property("Optimize"))?OptimizationLevel.Release:OptimizationLevel.Debug,
            bool.Parse(Property("AllowUnsafeBlocks")),Property("DefineConstants").Split(';',StringSplitOptions.RemoveEmptyEntries),
            Output:output);
        if(items.TryGetProperty("CscCommandLineArgs",out var compilerArguments)) {
            string directory=Path.GetFullPath(Property("MSBuildProjectDirectory"));
            string generatedDirectory=Path.GetFullPath(Property("CompilerGeneratedFilesOutputPath"),directory);
            string[] arguments=compilerArguments.EnumerateArray().Select(i=>i.GetProperty("Identity").GetString()!).ToArray();
            var command=ControllerCompilerReplay.Parse(arguments,directory);
            var generatedFiles=Directory.GetFiles(generatedDirectory,"*.cs",SearchOption.AllDirectories);
            using var symbols=MetadataReaderProvider.FromPortablePdbStream(File.OpenRead(Path.ChangeExtension(image,".pdb")));
            var pdb=symbols.GetMetadataReader();
            // PDB document order selects generator tree order ONLY; no proof
            // is minted until the independent full PE/PDB byte rebuild.
            var order=pdb.Documents.Select((h,i)=>(file:pdb.GetString(pdb.GetDocument(h).Name),index:i))
                .ToDictionary(d=>d.file,d=>d.index,StringComparer.OrdinalIgnoreCase);
            if(arguments.Length==0||generatedFiles.Any(f=>!order.ContainsKey(f)))
                throw new InvalidOperationException("UNVERIFIED_RW_S2_RECIPE_CAPTURE_COMPILER_INPUTS");
            var generated=generatedFiles.OrderBy(f=>order[f]).Select(file=>new ControllerSourceInput(
                Path.GetRelativePath(root,file).Replace('\\','/'),ControllerApplicationRecipeInput.Pin(file).Sha256)).ToArray();
            profile=profile with {Replay=new(directory,arguments,generated,
                command.SourceLink==null?null:ControllerApplicationRecipeInput.Pin(command.SourceLink))};
        }
        var manifest=new ControllerApplicationRecipeInput.Manifest(root,sources,references,profile,image,
            Path.ChangeExtension(image,".pdb"),runtime);
        File.WriteAllText(destination,JsonSerializer.Serialize(manifest));
        return destination;
    }
}
