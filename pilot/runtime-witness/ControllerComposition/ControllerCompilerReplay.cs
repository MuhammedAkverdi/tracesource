using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;
using Microsoft.CodeAnalysis.Text;

namespace Trace.RuntimeWitness.ControllerComposition;

// Untrusted build inputs. No analyzer, generator, MSBuild, response file or
// customer code is executed here. Only TWO byte-exact PE/PDB emits admit them.
internal sealed record ControllerCompilerReplayProfile(string Directory,string[] Arguments,
    ControllerSourceInput[] Generated,ControllerHostFile? SourceLink);

internal sealed class ControllerCompilerReplay
{
    internal CSharpCompilation Compilation {get;}
    internal IReadOnlySet<string> OriginalPaths {get;}
    readonly CSharpCommandLineArguments command;
    readonly EmbeddedText[] embedded;
    readonly byte[]? sourceLink;
    ControllerCompilerReplay(CSharpCompilation compilation,HashSet<string> originalPaths,
        CSharpCommandLineArguments command,EmbeddedText[] embedded,byte[]? sourceLink)
        {Compilation=compilation;OriginalPaths=originalPaths;this.command=command;this.embedded=embedded;this.sourceLink=sourceLink;}

    internal static ControllerCompilerReplay Build(string root,IReadOnlyList<ControllerSourceInput> sources,
        IReadOnlyList<ControllerReferenceInput> references,ControllerCompilerProfile profile,Func<string,string?,byte[]> pin)
    {
        var input=profile.Replay!;
        if(input.Arguments==null||input.Generated==null||input.Arguments.Length is <1 or >2048||input.Generated.Length>256||
            input.Arguments.Sum(a=>a?.Length??0)>262144||input.Arguments.Any(a=>string.IsNullOrEmpty(a)||a.Length>16384||
                a[0]=='@'||a.IndexOf('\0')>=0||Unsupported(a))||!Path.IsPathFullyQualified(input.Directory)||
            !(string.Equals(root,Path.GetFullPath(input.Directory),StringComparison.OrdinalIgnoreCase)||Inside(root,Path.GetFullPath(input.Directory))))
            throw Refuse("COMPILER_REPLAY_PROFILE");
        // Parsing is data-only: reject all options that could resolve a file
        // during parsing. Compiler references below come only from pinned bytes.
        var command=Parse(input.Arguments,input.Directory);
        if(command.Errors.Any(e=>e.Severity==DiagnosticSeverity.Error)||!command.CompilationOptions.Deterministic||
            command.CompilationOptions.OutputKind!=profile.Output||command.CompilationOptions.OptimizationLevel!=profile.Optimization||
            command.CompilationOptions.AllowUnsafe!=profile.AllowUnsafe||command.ParseOptions.LanguageVersion!=profile.Language||
            !command.ParseOptions.PreprocessorSymbolNames.SequenceEqual(profile.Defines)||command.ChecksumAlgorithm!=SourceHashAlgorithm.Sha256||
            command.EmitOptions.DebugInformationFormat!=DebugInformationFormat.PortablePdb||command.PathMap.Length!=0||
            command.CompilationName!=profile.AssemblyName||command.SourceFiles.Length!=sources.Count||
            command.MetadataReferences.Length!=references.Count)throw Refuse("COMPILER_REPLAY_PROFILE");
        var paths=new HashSet<string>(StringComparer.OrdinalIgnoreCase);var trees=new List<SyntaxTree>();
        var utf8=new UTF8Encoding(false,true);
        for(int i=0;i<sources.Count;i++) {
            var source=sources[i];string path=Local(root,source.File);
            if(!paths.Add(path)||!string.Equals(command.SourceFiles[i].Path,path,StringComparison.OrdinalIgnoreCase))throw Refuse("SOURCE_PATH");
            byte[] bytes=pin(path,source.Sha256);
            if(utf8.GetString(bytes).StartsWith('\ufeff'))throw Refuse("SOURCE_ENCODING");
            using var stream=new MemoryStream(bytes,false);
            var tree=CSharpSyntaxTree.ParseText(SourceText.From(stream,utf8,SourceHashAlgorithm.Sha256,canBeEmbedded:true),command.ParseOptions,path);
            if(tree.GetRoot().DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.LineDirectiveTrivia)||
                t.IsKind(SyntaxKind.LineSpanDirectiveTrivia)||t.IsKind(SyntaxKind.PragmaChecksumDirectiveTrivia)))throw Refuse("SOURCE_REMAP");
            trees.Add(tree);
        }
        var originalPaths=new HashSet<string>(paths,StringComparer.OrdinalIgnoreCase);
        var generatedPaths=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var generated in input.Generated) {
            if(generated==null)throw Refuse("SOURCE_PATH");
            string path=Local(root,generated.File);
            if(!paths.Add(path))throw Refuse("SOURCE_PATH");
            byte[] bytes=pin(path,generated.Sha256);
            // SDK generators emit UTF-8/SHA1 SourceText, while saving a UTF-8
            // file. SHA1 is ONLY a compiler input; it grants NO source subject.
            string text=utf8.GetString(bytes);if(text.StartsWith('\ufeff'))text=text[1..];
            trees.Add(CSharpSyntaxTree.ParseText(SourceText.From(text,Encoding.UTF8,SourceHashAlgorithm.Sha1),command.ParseOptions,path));
            generatedPaths.Add(path);
        }
        var metadata=new List<MetadataReference>();var referencePaths=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for(int i=0;i<references.Count;i++) {
            var reference=references[i];var selected=command.MetadataReferences[i];string path=Path.GetFullPath(reference.File);
            if(!referencePaths.Add(path)||!reference.IncludeCompilerPath||!Path.IsPathFullyQualified(selected.Reference)||
                !string.Equals(path,selected.Reference,StringComparison.OrdinalIgnoreCase)||selected.Properties.EmbedInteropTypes||
                selected.Properties.Kind!=MetadataImageKind.Assembly||selected.Properties.Aliases.Length!=0)throw Refuse("REFERENCE_ALIAS");
            metadata.Add(MetadataReference.CreateFromImage(pin(path,reference.Sha256),selected.Properties,filePath:path));
        }
        // An embedded document outside the pinned original list is unsupported.
        if(command.EmbeddedFiles.Any(f=>!originalPaths.Contains(f.Path)))throw Refuse("COMPILER_REPLAY_PROFILE");
        byte[]? sourceLink=null;
        if(command.SourceLink!=null) {
            if(input.SourceLink==null||!Inside(root,command.SourceLink)||
                !string.Equals(command.SourceLink,Path.GetFullPath(input.SourceLink.File),StringComparison.OrdinalIgnoreCase))throw Refuse("COMPILER_REPLAY_PROFILE");
            sourceLink=pin(input.SourceLink.File,input.SourceLink.Sha256);
        } else if(input.SourceLink!=null)throw Refuse("COMPILER_REPLAY_PROFILE");
        var options=command.CompilationOptions.WithSourceReferenceResolver(new SourceFileResolver(command.SourcePaths,command.BaseDirectory,command.PathMap))
            .WithXmlReferenceResolver(new XmlFileResolver(command.BaseDirectory));
        var compilation=CSharpCompilation.Create(command.CompilationName,trees,metadata,options);
        var embedded=trees.Where(t=>command.EmbeddedFiles.Any(f=>string.Equals(f.Path,t.FilePath,StringComparison.OrdinalIgnoreCase))||generatedPaths.Contains(t.FilePath))
            .Select(t=>EmbeddedText.FromSource(t.FilePath,t.GetText())).ToArray();
        return new(compilation,originalPaths,command,embedded,sourceLink);
    }
    internal bool Emit(Stream image,Stream symbols,byte[] expectedPe)
    {
        using var reader=new PEReader(new MemoryStream(expectedPe,false));
        var directories=reader.ReadDebugDirectory().Where(e=>e.Type==DebugDirectoryEntryType.CodeView).ToArray();
        if(directories.Length!=1)throw Refuse("COMPILER_REPLAY_PROFILE");
        // Untrusted candidate path selects the emit path only. It does not
        // open that path, and equality of BOTH complete outputs is mandatory.
        string pdbPath=reader.ReadCodeViewDebugDirectoryData(directories[0]).Path;
        using var resources=Compilation.CreateDefaultWin32Resources(true,false,null,null);
        using var link=sourceLink==null?null:new MemoryStream(sourceLink,false);
        return Compilation.Emit(image,symbols,win32Resources:resources,sourceLinkStream:link,embeddedTexts:embedded,
            options:command.EmitOptions.WithPdbFilePath(pdbPath)).Success;
    }
    static bool Unsupported(string argument)
    {
        string flag=argument.TrimStart('/','-').Split(':',2)[0];
        return new[]{"ruleset","win32res","win32icon","win32manifest","resource","res","linkresource","linkres",
            "keyfile","keycontainer","appconfig","recurse","pathmap"}.Contains(flag,StringComparer.OrdinalIgnoreCase);
    }
    internal static CSharpCommandLineArguments Parse(string[] arguments,string directory)
    {
        if(arguments==null||arguments.Length is <1 or >2048||arguments.Sum(a=>a?.Length??0)>262144||
            arguments.Any(a=>string.IsNullOrEmpty(a)||a.Length>16384||a[0]=='@'||a.IndexOf('\0')>=0||Unsupported(a)))
            throw Refuse("COMPILER_REPLAY_PROFILE");
        return CSharpCommandLineParser.Default.Parse(arguments,directory,null);
    }
    static bool Inside(string root,string path)=>path.StartsWith(root.TrimEnd(Path.DirectorySeparatorChar)+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase);
    static string Local(string root,string file)
    {
        if(string.IsNullOrEmpty(file)||Path.IsPathRooted(file)||file.Contains('\\')||file.Split('/').Any(p=>p.Length==0||p is "." or ".."||
            p.EndsWith('.')||p.EndsWith(' ')||p.IndexOfAny(Path.GetInvalidFileNameChars())>=0)||!file.EndsWith(".cs",StringComparison.Ordinal))throw Refuse("SOURCE_PATH");
        string path=Path.GetFullPath(Path.Combine(root,file));if(!Inside(root,path))throw Refuse("SOURCE_PATH");return path;
    }
    static InvalidOperationException Refuse(string code)=>new("UNVERIFIED_RW_S2_SOURCE_"+code);
}
