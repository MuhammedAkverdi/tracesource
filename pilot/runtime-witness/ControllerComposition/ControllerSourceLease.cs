using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Mvc;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Emit;
using Microsoft.CodeAnalysis.Text;
using Trace.ReceivingRequestSpike;

namespace Trace.RuntimeWitness.ControllerComposition;

internal sealed record ControllerSourceSubject(string Hash,int Start,int Length,string Document="controller.cs");
internal interface IControllerBuildLifetime { bool Live {get;} }
internal interface IControllerSourceLease {
    bool Live {get;} ControllerSourceSubject? Subject(MethodInfo method);
    ControllerAsyncSourceSubject? AsyncSubject(MethodInfo method)=>null;
}

// Bounded trusted compiler adapter for TRACE-owned fixture sources. No customer
// build/restore and no serialized build receipt. Each dependency and compiler
// image is pinned while the independently reproducible PE/PDB is loaded.
// Bank/operator build-receipt admission remains a separate capability.
internal sealed class ControllerBuildOutput : IDisposable, IControllerBuildLifetime
{
    readonly List<FileStream> pins=[];
    Dictionary<int,ControllerMethodSource> subjects=[];
    byte[] pe=[],pdb=[];
    bool closed;
    internal bool Live=>!closed;
    bool IControllerBuildLifetime.Live=>Live;
    internal byte[] Image=>pe.ToArray();
    internal byte[] Symbols=>pdb.ToArray();
    ControllerBuildOutput() { }
    internal static ControllerBuildOutput CompileOwnedFixture(string source,OutputKind kind=OutputKind.DynamicallyLinkedLibrary)
    {
        var output=new ControllerBuildOutput();
        try {
            if(kind is not (OutputKind.DynamicallyLinkedLibrary or OutputKind.ConsoleApplication))
                throw new InvalidOperationException("CONTROLLER_SOURCE_PROFILE_UNSUPPORTED");
            var utf8=new UTF8Encoding(false,true);var bytes=utf8.GetBytes(source);
            var paths=((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator)
                .Append(typeof(CSharpCompilation).Assembly.Location).Append(typeof(Compilation).Assembly.Location).Distinct().Order().ToArray();
            var references=new List<MetadataReference>();
            foreach(var path in paths) {
                var pin=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);output.pins.Add(pin);
                using var memory=new MemoryStream();pin.CopyTo(memory);
                references.Add(MetadataReference.CreateFromImage(memory.ToArray()));
            }
            var tree=CSharpSyntaxTree.ParseText(SourceText.From(source,utf8,SourceHashAlgorithm.Sha256),path:"controller.cs");
            var compilation=CSharpCompilation.Create("TraceOwnedControllerFixture",[tree],references,
                new CSharpCompilationOptions(kind,optimizationLevel:OptimizationLevel.Release,deterministic:true));
            using var pe=new MemoryStream();using var pdb=new MemoryStream();
            if(!compilation.Emit(pe,pdb,options:new EmitOptions(debugInformationFormat:DebugInformationFormat.PortablePdb,pdbFilePath:"controller.pdb")).Success)
                throw new InvalidOperationException("CONTROLLER_COMPILER_DIAGNOSTICS");
            output.pe=pe.ToArray();output.pdb=pdb.ToArray();
            // A second actual deterministic compilation must agree byte-exact,
            // including symbols. This is no MVID-only or source-alias binding.
            using var again=new MemoryStream();using var symbols=new MemoryStream();
            if(!compilation.Emit(again,symbols,options:new EmitOptions(debugInformationFormat:DebugInformationFormat.PortablePdb,pdbFilePath:"controller.pdb")).Success||
                !again.ToArray().AsSpan().SequenceEqual(output.pe)||!symbols.ToArray().AsSpan().SequenceEqual(output.pdb))
                throw new InvalidOperationException("CONTROLLER_REBUILD_MISMATCH");
            output.subjects=ControllerMethodSources.Bind(compilation,output.pe);
            return output;
        } catch {output.Dispose();throw;}
    }
    internal ControllerSourceLease LoadPinned(string imagePath,string symbolsPath)
    {
        if(closed)throw new InvalidOperationException("CONTROLLER_BUILD_CLOSED");
        FileStream? image=null,symbols=null;
        try {
            image=new FileStream(imagePath,FileMode.Open,FileAccess.Read,FileShare.Read);
            symbols=new FileStream(symbolsPath,FileMode.Open,FileAccess.Read,FileShare.Read);
            using var bytes=new MemoryStream();image.CopyTo(bytes);using var debug=new MemoryStream();symbols.CopyTo(debug);
            if(!bytes.ToArray().AsSpan().SequenceEqual(pe)||!debug.ToArray().AsSpan().SequenceEqual(pdb))
                throw new InvalidOperationException("CONTROLLER_SOURCE_ARTIFACT_MISMATCH");
            using var loadedPe=new MemoryStream(pe,false);using var loadedPdb=new MemoryStream(pdb,false);
            var assembly=new AssemblyLoadContext(null,isCollectible:false).LoadFromStream(loadedPe,loadedPdb);
            var result=new ControllerSourceLease(this,image,symbols,assembly,subjects,pdb,pe);
            image=null;symbols=null;return result;
        } finally {image?.Dispose();symbols?.Dispose();}
    }
    public void Dispose(){if(closed)return;closed=true;foreach(var pin in pins)pin.Dispose();}
}

internal sealed class ControllerSourceLease : IDisposable, IControllerSourceLease
{
    readonly IControllerBuildLifetime build;
    readonly FileStream image,symbols;
    readonly Dictionary<int,ControllerSourceSubject> subjects=[];
    readonly Dictionary<int,ControllerAsyncSourceSubject> asyncSubjects=[];
    bool closed;
    internal Assembly Assembly {get;}
    internal bool Live=>!closed&&build.Live;
    bool IControllerSourceLease.Live=>Live;
    ControllerSourceSubject? IControllerSourceLease.Subject(MethodInfo method)=>Subject(method);
    ControllerAsyncSourceSubject? IControllerSourceLease.AsyncSubject(MethodInfo method)=>AsyncSubject(method);
    internal ControllerSourceLease(IControllerBuildLifetime build,FileStream image,FileStream symbols,Assembly assembly,
        IReadOnlyDictionary<int,ControllerMethodSource> manifest,byte[] pdb,byte[] pe)
    {
        this.build=build;this.image=image;this.symbols=symbols;Assembly=assembly;
        using var provider=MetadataReaderProvider.FromPortablePdbStream(new MemoryStream(pdb,false));var reader=provider.GetMetadataReader();
        using var peReader=new PEReader(new MemoryStream(pe,false));
        var codeview=peReader.ReadDebugDirectory().Where(e=>e.Type==DebugDirectoryEntryType.CodeView).ToArray();
        if(codeview.Length!=1||peReader.ReadCodeViewDebugDirectoryData(codeview[0]).Guid!=new Guid(reader.DebugMetadataHeader!.Id.AsSpan()[..16]))
            throw new InvalidOperationException("CONTROLLER_PDB_IDENTITY_MISMATCH");
        foreach(var type in assembly.GetTypes().Where(t=>!t.IsAbstract&&typeof(ControllerBase).IsAssignableFrom(t)))
            foreach(var method in type.GetMethods(BindingFlags.Public|BindingFlags.Instance|BindingFlags.DeclaredOnly)) {
                if(method.IsGenericMethod||method.GetCustomAttribute<NonActionAttribute>()!=null||
                    !manifest.TryGetValue(method.MetadataToken,out var fact)||!ControllerMethodSources.Matches(method,fact))continue;
                var source=fact.Source;
                var synchronous=ReceivingRequestRuntime.IsSynchronousAction(method);
                var move=synchronous?null:ControllerAsyncProfile.MoveNext(method,reader);
                if(!synchronous&&move==null)continue;
                var info=reader.GetMethodDebugInformation((MethodDefinitionHandle)MetadataTokens.Handle((move??method).MetadataToken));
                var points=info.GetSequencePoints().Where(p=>!p.IsHidden).ToArray();
                if(points.Length==0)continue;
                bool valid=points.All(p=> {
                    var document=reader.GetDocument(p.Document.IsNil?info.Document:p.Document);
                    return fact.Contains(p)&&reader.GetGuid(document.HashAlgorithm)==new Guid("8829d00f-11b8-4213-878b-770e8597ac16")&&
                        Convert.ToHexString(reader.GetBlobBytes(document.Hash)).ToLowerInvariant()==source.Hash&&reader.GetString(document.Name)==(fact.PdbDocument??source.Document);
                });
                if(valid) {
                    if(synchronous)subjects.Add(method.MetadataToken,source);
                    else asyncSubjects.Add(method.MetadataToken,new(method.Module.ModuleVersionId,method.MetadataToken,move!.MetadataToken,source));
                }
            }
    }
    internal ControllerSourceSubject? Subject(MethodInfo method)=>Live&&ReferenceEquals(method.Module,Assembly.ManifestModule)&&
        subjects.TryGetValue(method.MetadataToken,out var subject)?subject:null;
    internal ControllerAsyncSourceSubject? AsyncSubject(MethodInfo method)=>Live&&ReferenceEquals(method.Module,Assembly.ManifestModule)&&
        asyncSubjects.TryGetValue(method.MetadataToken,out var subject)?subject:null;
    public void Dispose(){if(closed)return;closed=true;image.Dispose();symbols.Dispose();}
}
