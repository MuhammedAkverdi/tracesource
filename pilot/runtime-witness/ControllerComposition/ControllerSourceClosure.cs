using System.Reflection;
using System.Reflection.Metadata;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Emit;
using Microsoft.CodeAnalysis.Text;

namespace Trace.RuntimeWitness.ControllerComposition;

// Operator inputs select a reproducible build, never assert that it is trusted.
// Admission requires actual compiler output == exact pinned PE AND portable PDB.
internal sealed record ControllerSourceInput(string File,string Sha256);
internal sealed record ControllerReferenceInput(string File,string Sha256,bool IncludeCompilerPath=true);
internal sealed record ControllerCompilerProfile(string AssemblyName,LanguageVersion Language,
    OptimizationLevel Optimization,bool AllowUnsafe,string[] Defines,string? PdbFile=null,
    OutputKind Output=OutputKind.DynamicallyLinkedLibrary,ControllerCompilerReplayProfile? Replay=null);

// Read-only, in-process C# DLL rebuild. No MSBuild, restore, analyzer, generator,
// customer execution or serialized certificate. Unsupported build inputs fail
// byte equality instead of granting a partially verified source closure.
internal sealed class ControllerSourceClosure : IDisposable,IControllerBuildLifetime
{
    readonly List<FileStream> pins=[];
    Dictionary<int,ControllerMethodSource> subjects=[];
    byte[] pe=[],pdb=[];
    long inputBytes;
    bool closed;
    OutputKind output;
    public bool Live=>!closed;
    ControllerSourceClosure() { }
    internal static ControllerSourceClosure Rebuild(string sourceRoot,IReadOnlyList<ControllerSourceInput> sources,
        IReadOnlyList<ControllerReferenceInput> references,ControllerCompilerProfile profile,
        string imagePath,string symbolsPath)
    {
        var result=new ControllerSourceClosure();
        try {
            if(!OperatingSystem.IsWindows()||sources.Count is <1 or >256||references.Count is <1 or >1024||
                string.IsNullOrEmpty(profile.AssemblyName)||profile.AssemblyName.Length>128||
                !profile.AssemblyName.All(c=>char.IsAsciiLetterOrDigit(c)||c is '.' or '_')||
                profile.Language is not (LanguageVersion.CSharp12 or LanguageVersion.CSharp13)||
                profile.Optimization is not (OptimizationLevel.Debug or OptimizationLevel.Release)||
                profile.Output is not (OutputKind.DynamicallyLinkedLibrary or OutputKind.ConsoleApplication)||
                profile.Defines.Length>64||profile.Defines.Any(d=>!SyntaxFacts.IsValidIdentifier(d))||
                profile.Defines.Distinct(StringComparer.Ordinal).Count()!=profile.Defines.Length||
                (profile.PdbFile!=null&&(profile.PdbFile.Length is <1 or >128||
                    !profile.PdbFile.All(c=>char.IsAsciiLetterOrDigit(c)||c is '.' or '_'))))
                throw Refuse("PROFILE_UNSUPPORTED");
            string root=Path.GetFullPath(sourceRoot);RejectReparse(root);
            // Compiler images are retained for the entire lifetime, independent
            // of reference-list contents. The current host supplies Roslyn.
            foreach(var compiler in new[]{typeof(CSharpCompilation).Assembly,typeof(Compilation).Assembly})
                result.Pin(compiler.Location,null);
            if(profile.Replay!=null) {
                var replay=ControllerCompilerReplay.Build(root,sources,references,profile,result.Pin);
                byte[] replayPe=result.Pin(imagePath,null),replayPdb=result.Pin(symbolsPath,null);
                for(int pass=0;pass<2;pass++) {
                    using var image=new MemoryStream();using var symbols=new MemoryStream();
                    if(!replay.Emit(image,symbols,replayPe))throw Refuse("COMPILER_DIAGNOSTICS");
                    if(!image.ToArray().AsSpan().SequenceEqual(replayPe)||!symbols.ToArray().AsSpan().SequenceEqual(replayPdb))
                        throw Refuse("REBUILD_MISMATCH");
                }
                result.subjects=ControllerMethodSources.Bind(replay.Compilation,replayPe,replay.OriginalPaths,root);
                result.pe=replayPe;result.pdb=replayPdb;result.output=profile.Output;return result;
            }
            var trees=new List<SyntaxTree>();var paths=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var utf8=new UTF8Encoding(false,true);
            foreach(var source in sources) {
                if(Path.IsPathRooted(source.File)||source.File.Contains('\\')||source.File.Split('/').Any(p=>p.Length==0||p is "." or ".."||
                    p.EndsWith('.')||p.EndsWith(' ')||p.IndexOfAny(Path.GetInvalidFileNameChars())>=0)||
                    !source.File.EndsWith(".cs",StringComparison.Ordinal)||!paths.Add(source.File))throw Refuse("SOURCE_PATH");
                string path=Path.GetFullPath(Path.Combine(root,source.File));
                if(!path.StartsWith(root.TrimEnd(Path.DirectorySeparatorChar)+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))
                    throw Refuse("SOURCE_PATH");
                byte[] bytes=result.Pin(path,source.Sha256);
                // SourceText's checksum must bind the exact snapshot bytes.
                // BOM/alternate encoding is outside this initial profile.
                string text=utf8.GetString(bytes);
                if(text.StartsWith('\ufeff'))throw Refuse("SOURCE_ENCODING");
                var tree=CSharpSyntaxTree.ParseText(SourceText.From(text,utf8,SourceHashAlgorithm.Sha256),
                    new CSharpParseOptions(profile.Language,preprocessorSymbols:profile.Defines),source.File);
                if(tree.GetRoot().DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.LineDirectiveTrivia)||
                    t.IsKind(SyntaxKind.LineSpanDirectiveTrivia)||t.IsKind(SyntaxKind.PragmaChecksumDirectiveTrivia)))
                    throw Refuse("SOURCE_REMAP");
                trees.Add(tree);
            }
            var metadata=new List<MetadataReference>();var refPaths=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var reference in references) {
                string path=Path.GetFullPath(reference.File);
                if(!refPaths.Add(path)||string.Equals(path,Path.GetFullPath(imagePath),StringComparison.OrdinalIgnoreCase))throw Refuse("REFERENCE_ALIAS");
                metadata.Add(MetadataReference.CreateFromImage(result.Pin(path,reference.Sha256),filePath:reference.IncludeCompilerPath?path:null));
            }
            var compilation=CSharpCompilation.Create(profile.AssemblyName,trees,metadata,
                new CSharpCompilationOptions(profile.Output,optimizationLevel:profile.Optimization,
                    allowUnsafe:profile.AllowUnsafe,deterministic:true));
            byte[] expectedPe=result.Pin(imagePath,null),expectedPdb=result.Pin(symbolsPath,null);
            for(int pass=0;pass<2;pass++) {
                using var image=new MemoryStream();using var symbols=new MemoryStream();
                var emitted=compilation.Emit(image,symbols,options:new EmitOptions(debugInformationFormat:DebugInformationFormat.PortablePdb,
                    pdbFilePath:profile.PdbFile??profile.AssemblyName+".pdb"));
                if(!emitted.Success)throw Refuse("COMPILER_DIAGNOSTICS");
                if(!image.ToArray().AsSpan().SequenceEqual(expectedPe)||!symbols.ToArray().AsSpan().SequenceEqual(expectedPdb))
                    throw Refuse("REBUILD_MISMATCH");
            }
            result.subjects=ControllerMethodSources.Bind(compilation,expectedPe);
            result.pe=expectedPe;result.pdb=expectedPdb;result.output=profile.Output;return result;
        } catch(DecoderFallbackException) {result.Dispose();throw Refuse("SOURCE_ENCODING");}
        catch(IOException) {result.Dispose();throw Refuse("INPUT_UNAVAILABLE");}
        catch(UnauthorizedAccessException) {result.Dispose();throw Refuse("INPUT_UNAVAILABLE");}
        catch {result.Dispose();throw;}
    }
    internal ControllerSourceLease LoadPinned(string imagePath,string symbolsPath)
        =>LoadArtifact(imagePath,symbolsPath,false);
    internal ControllerEntryLease LoadEntryPinned(string imagePath,string symbolsPath)
        =>new(LoadArtifact(imagePath,symbolsPath,true));
    internal ControllerEntryLease LoadEntryPinned(string imagePath,string symbolsPath,IReadOnlyList<ControllerRuntimeInput> runtime)
    {
        if(closed)throw Refuse("BUILD_CLOSED");
        if(output!=OutputKind.ConsoleApplication)throw Refuse("LOAD_PROFILE");
        // Refuse a bad PE/PDB before loading irreversible Default-context
        // dependencies. Retain both files through the subsequent actual load.
        RejectReparse(Path.GetFullPath(imagePath));RejectReparse(Path.GetFullPath(symbolsPath));
        using var imagePin=new FileStream(imagePath,FileMode.Open,FileAccess.Read,FileShare.Read);
        using var symbolsPin=new FileStream(symbolsPath,FileMode.Open,FileAccess.Read,FileShare.Read);
        using var imageBytes=new MemoryStream();imagePin.CopyTo(imageBytes);
        using var symbolBytes=new MemoryStream();symbolsPin.CopyTo(symbolBytes);
        if(!imageBytes.ToArray().AsSpan().SequenceEqual(pe)||!symbolBytes.ToArray().AsSpan().SequenceEqual(pdb))throw Refuse("ARTIFACT_MISMATCH");
        var dependencies=new ControllerDependencyLease(imagePath,Convert.ToHexString(SHA256.HashData(pe)).ToLowerInvariant(),runtime);
        ControllerSourceLease? source=null;
        try {
            source=LoadArtifact(imagePath,symbolsPath,true);dependencies.Attach(source.Assembly);
            return new(source,dependencies);
        } catch {source?.Dispose();dependencies.Dispose();throw;}
    }
    ControllerSourceLease LoadArtifact(string imagePath,string symbolsPath,bool entry)
    {
        if(closed)throw Refuse("BUILD_CLOSED");
        if(entry!=(output==OutputKind.ConsoleApplication))throw Refuse("LOAD_PROFILE");
        FileStream? image=null,symbols=null;
        try {
            RejectReparse(Path.GetFullPath(imagePath));RejectReparse(Path.GetFullPath(symbolsPath));
            image=new FileStream(imagePath,FileMode.Open,FileAccess.Read,FileShare.Read);
            symbols=new FileStream(symbolsPath,FileMode.Open,FileAccess.Read,FileShare.Read);
            using var imageBytes=new MemoryStream();image.CopyTo(imageBytes);
            using var symbolBytes=new MemoryStream();symbols.CopyTo(symbolBytes);
            if(!imageBytes.ToArray().AsSpan().SequenceEqual(pe)||!symbolBytes.ToArray().AsSpan().SequenceEqual(pdb))throw Refuse("ARTIFACT_MISMATCH");
            // Load the proven bytes, not a preloaded same-MVID assembly alias.
            using var code=new MemoryStream(pe,false);using var debug=new MemoryStream(pdb,false);
            Assembly assembly;
            if(entry) {
                // A preloaded module, even with the same MVID, is not the
                // proven bytes. The host owns this load in the default context.
                lock(EntryLoadSync) {
                    using var reader=new System.Reflection.PortableExecutable.PEReader(new MemoryStream(pe,false));
                    var metadata=reader.GetMetadataReader();
                    string name=metadata.GetString(metadata.GetAssemblyDefinition().Name);
                    if(AssemblyLoadContext.Default.Assemblies.Any(a=>string.Equals(a.GetName().Name,name,StringComparison.OrdinalIgnoreCase)))
                        throw Refuse("ENTRY_PRELOADED");
                    try {assembly=AssemblyLoadContext.Default.LoadFromStream(code,debug);}
                    catch(FileLoadException) {throw Refuse("ENTRY_LOAD_CONFLICT");}
                }
            } else assembly=new AssemblyLoadContext(null,isCollectible:false).LoadFromStream(code,debug);
            var lease=new ControllerSourceLease(this,image,symbols,assembly,subjects,pdb,pe);
            image=null;symbols=null;return lease;
        } finally {image?.Dispose();symbols?.Dispose();}
    }
    static readonly object EntryLoadSync=new();
    byte[] Pin(string file,string? hash)
    {
        string path=Path.GetFullPath(file);RejectReparse(path);
        if(hash!=null&&(hash.Length!=64||!hash.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f')))throw Refuse("INPUT_HASH");
        var pin=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);pins.Add(pin);
        inputBytes+=pin.Length;
        if(pin.Length>64*1024*1024||inputBytes>512*1024*1024)throw Refuse("INPUT_LIMIT");
        using var memory=new MemoryStream();pin.CopyTo(memory);byte[] bytes=memory.ToArray();
        if(hash!=null&&Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant()!=hash)throw Refuse("INPUT_HASH");
        return bytes;
    }
    static void RejectReparse(string path)
    {
        // Local files only. Device/UNC namespaces and alternate streams cannot
        // substitute an unregistered network or a different snapshot identity.
        if(path.StartsWith("\\\\",StringComparison.Ordinal)||path[(Path.GetPathRoot(path)?.Length??0)..].Contains(':'))
            throw Refuse("PATH_UNSUPPORTED");
        for(string? current=path;current!=null;current=Path.GetDirectoryName(current))
            if((File.GetAttributes(current)&FileAttributes.ReparsePoint)!=0)throw Refuse("PATH_REPARSE");
    }
    static InvalidOperationException Refuse(string code)=>new("UNVERIFIED_RW_S2_SOURCE_"+code);
    public void Dispose(){if(closed)return;closed=true;foreach(var pin in pins)pin.Dispose();}
}
