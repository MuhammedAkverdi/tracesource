using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Runtime.Loader;
using System.Security.Cryptography;

namespace Trace.RuntimeWitness.ControllerComposition;

internal sealed record ControllerRuntimeInput(string Name,string File,string Sha256);

// A managed AssemblyRef closure, not a framework/native/compiler certificate.
// Inputs identify exact runtime images; compile-time reference assemblies are
// insufficient. No deps.json assertion or listener event supplies authority.
internal sealed class ControllerDependencyLease : IDisposable
{
    sealed record Image(string Path,byte[] Bytes,AssemblyName Name,Guid Mvid,bool Framework);
    readonly object sync=new();
    readonly List<FileStream> pins=[];
    readonly Dictionary<string,Image> images=new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string,Assembly> loaded=new(StringComparer.OrdinalIgnoreCase);
    readonly string rootName;
    bool closed,attached;
    long bytes;
    internal bool Live {get {lock(sync) {
        if(closed||!attached)return false;
        try {
            foreach(var (name,assembly) in loaded) {
                var image=images[name];
                if(AssemblyLoadContext.GetLoadContext(assembly)!=AssemblyLoadContext.Default||
                    assembly.ManifestModule.ModuleVersionId!=image.Mvid||assembly.GetName().FullName!=image.Name.FullName||
                    !AssemblyLoadContext.Default.Assemblies.Any(a=>ReferenceEquals(a,assembly)))closed=true;
            }
        } catch {closed=true;}
        return !closed;
    }}}
    internal ControllerDependencyLease(string root,string rootHash,IReadOnlyList<ControllerRuntimeInput> inputs)
    {
        rootName="";
        try {
            if(!OperatingSystem.IsWindows()||inputs.Count is <1 or >1024)throw Refuse("PROFILE");
            var map=new Dictionary<string,ControllerRuntimeInput>(StringComparer.OrdinalIgnoreCase);
            foreach(var input in inputs) {
                if(string.IsNullOrEmpty(input.Name)||input.Name.Length>256||!map.TryAdd(input.Name,input))throw Refuse("INPUT_ALIAS");
            }
            var initial=Read(root,rootHash,false);rootName=initial.Name.Name!;images.Add(rootName,initial);
            var frameworkBindings=new List<(AssemblyName Reference,Image Image)>();
            var queue=new Queue<Image>();queue.Enqueue(initial);
            while(queue.TryDequeue(out var image)) {
                using var pe=new PEReader(new MemoryStream(image.Bytes,false));var metadata=pe.GetMetadataReader();
                foreach(var handle in metadata.AssemblyReferences) {
                    var reference=metadata.GetAssemblyReference(handle);string name=metadata.GetString(reference.Name);
                    if(!images.TryGetValue(name,out var dependency)) {
                        if(!map.TryGetValue(name,out var input))throw Refuse("MISSING");
                        dependency=Read(input.File,input.Sha256,IsFramework(input.File));
                        if(!string.Equals(name,dependency.Name.Name,StringComparison.OrdinalIgnoreCase))throw Refuse("IDENTITY");
                        images.Add(name,dependency);queue.Enqueue(dependency);
                    }
                    var expected=new AssemblyName {Name=name,Version=reference.Version,CultureName=metadata.GetString(reference.Culture)};
                    byte[] key=metadata.GetBlobBytes(reference.PublicKeyOrToken);
                    if((reference.Flags&AssemblyFlags.PublicKey)!=0)expected.SetPublicKey(key);else expected.SetPublicKeyToken(key);
                    if(expected.FullName!=dependency.Name.FullName) {
                        // Version text NEVER certifies runtime unification.
                        // Only installation framework images may be resolved
                        // by the actual Default CLR binder below. Private or
                        // copied deployment images keep exact identity rules.
                        if(!dependency.Framework||!string.Equals(expected.CultureName??"",dependency.Name.CultureName??"",StringComparison.OrdinalIgnoreCase)||
                            !(expected.GetPublicKeyToken()??[]).SequenceEqual(dependency.Name.GetPublicKeyToken()??[]))throw Refuse("IDENTITY");
                        frameworkBindings.Add((expected,dependency));
                    }
                }
                if(images.Count>1024)throw Refuse("LIMIT");
            }
            // Validate all conflicts before introducing any private dependency.
            foreach(var (name,image) in images) {
                var existing=AssemblyLoadContext.Default.Assemblies.Where(a=>string.Equals(a.GetName().Name,name,StringComparison.OrdinalIgnoreCase)).ToArray();
                if(existing.Length==0)continue;
                if(name==rootName||!image.Framework||existing.Length!=1||
                    existing[0].GetName().FullName!=image.Name.FullName||existing[0].ManifestModule.ModuleVersionId!=image.Mvid||
                    !string.Equals(existing[0].Location,image.Path,StringComparison.OrdinalIgnoreCase))throw Refuse("PRELOADED");
                loaded.Add(name,existing[0]);
            }
            foreach(var (name,image) in images) {
                if(name==rootName||loaded.ContainsKey(name))continue;
                using var code=new MemoryStream(image.Bytes,false);
                Assembly assembly=image.Framework?AssemblyLoadContext.Default.LoadFromAssemblyPath(image.Path):
                    AssemblyLoadContext.Default.LoadFromStream(code);
                if(assembly.GetName().FullName!=image.Name.FullName||assembly.ManifestModule.ModuleVersionId!=image.Mvid)throw Refuse("LOAD_CONFLICT");
                loaded.Add(name,assembly);
            }
            foreach(var binding in frameworkBindings) {
                Assembly resolved;
                // A preloaded newer framework does not prove support for a
                // request for an even newer version. Keep that bound closed.
                if(binding.Reference.Version==null||binding.Image.Name.Version==null||
                    binding.Reference.Version>binding.Image.Name.Version)throw Refuse("FRAMEWORK_BINDING");
                try {resolved=AssemblyLoadContext.Default.LoadFromAssemblyName(binding.Reference);}
                catch {throw Refuse("FRAMEWORK_BINDING");}
                if(!ReferenceEquals(resolved,loaded[binding.Image.Name.Name!])||AssemblyLoadContext.GetLoadContext(resolved)!=AssemblyLoadContext.Default||
                    resolved.GetName().FullName!=binding.Image.Name.FullName||resolved.ManifestModule.ModuleVersionId!=binding.Image.Mvid||
                    !string.Equals(resolved.Location,binding.Image.Path,StringComparison.OrdinalIgnoreCase))throw Refuse("FRAMEWORK_BINDING");
                // The exact selected file was hashed and read-locked above;
                // same name/version or a deployment alias cannot pass this.
            }
        } catch(InvalidOperationException error) when(error.Message.StartsWith("UNVERIFIED_RW_S2_DEPENDENCY_",StringComparison.Ordinal))
            {Dispose();throw;}
        catch {Dispose();throw Refuse("CLOSURE");}
    }
    internal void Attach(Assembly root)
    {
        lock(sync) {
            var image=images[rootName];
            if(closed||attached||AssemblyLoadContext.GetLoadContext(root)!=AssemblyLoadContext.Default||
                root.GetName().FullName!=image.Name.FullName||root.ManifestModule.ModuleVersionId!=image.Mvid)throw Refuse("ATTACH");
            loaded.Add(rootName,root);attached=true;
            if(!Live)throw Refuse("ATTACH");
        }
    }
    static bool IsFramework(string file)
    {
        string directory=Path.GetDirectoryName(Path.GetFullPath(file))!;
        string core=Path.GetDirectoryName(typeof(object).Assembly.Location)!;
        string? family=Path.GetDirectoryName(core),shared=family==null?null:Path.GetDirectoryName(family);
        // Framework-dependent installation only. A copied MVC DLL, a private
        // package directory or a self-contained app folder cannot confer this
        // role on every neighbouring application image.
        if(family==null||shared==null||Path.GetFileName(family)!="Microsoft.NETCore.App"||Path.GetFileName(shared)!="shared"||
            !Version.TryParse(Path.GetFileName(core),out var version)||version.Major!=Environment.Version.Major)return false;
        if(string.Equals(directory,core,StringComparison.OrdinalIgnoreCase))return true;
        string asp=Path.GetDirectoryName(typeof(Microsoft.AspNetCore.Mvc.ControllerBase).Assembly.Location)!;
        return Version.TryParse(Path.GetFileName(asp),out var aspVersion)&&aspVersion.Major==version.Major&&
            string.Equals(asp,Path.Combine(shared,"Microsoft.AspNetCore.App",Path.GetFileName(asp)),StringComparison.OrdinalIgnoreCase)&&
            string.Equals(directory,asp,StringComparison.OrdinalIgnoreCase);
    }
    Image Read(string file,string hash,bool framework)
    {
        if(!Path.IsPathFullyQualified(file)||file.StartsWith("\\\\",StringComparison.Ordinal)||hash==null||hash.Length!=64||
            !hash.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f'))throw Refuse("INPUT");
        string path=Path.GetFullPath(file);
        if(path[(Path.GetPathRoot(path)?.Length??0)..].Contains(':'))throw Refuse("PATH");
        for(string? current=path;current!=null;current=Path.GetDirectoryName(current))
            if((File.GetAttributes(current)&FileAttributes.ReparsePoint)!=0)throw Refuse("PATH");
        var pin=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);pins.Add(pin);
        bytes+=pin.Length;if(pin.Length>64*1024*1024||bytes>512*1024*1024)throw Refuse("LIMIT");
        using var memory=new MemoryStream();pin.CopyTo(memory);byte[] data=memory.ToArray();
        if(Convert.ToHexString(SHA256.HashData(data)).ToLowerInvariant()!=hash)throw Refuse("HASH");
        using var pe=new PEReader(new MemoryStream(data,false));var metadata=pe.GetMetadataReader();
        if(!metadata.IsAssembly||pe.PEHeaders.CorHeader==null)throw Refuse("METADATA_PROFILE");
        // Shared-framework images can contain runtime native implementation.
        // This closure never certifies that implementation; private mixed-mode
        // or P/Invoke modules remain outside the managed loader profile.
        if(!framework&&(pe.PEHeaders.CorHeader.Flags&CorFlags.ILOnly)==0)throw Refuse("NATIVE_PROFILE");
        if(metadata.AssemblyFiles.Count!=0)throw Refuse("MULTIMODULE_PROFILE");
        if(!framework&&metadata.GetTableRowCount(TableIndex.ModuleRef)!=0)throw Refuse("PRIVATE_PINVOKE_PROFILE");
        var definition=metadata.GetAssemblyDefinition();
        var name=new AssemblyName {Name=metadata.GetString(definition.Name),Version=definition.Version,CultureName=metadata.GetString(definition.Culture)};
        name.SetPublicKey(metadata.GetBlobBytes(definition.PublicKey));
        return new(path,data,name,metadata.GetGuid(metadata.GetModuleDefinition().Mvid),framework);
    }
    static InvalidOperationException Refuse(string code)=>new("UNVERIFIED_RW_S2_DEPENDENCY_"+code);
    public void Dispose(){lock(sync){closed=true;foreach(var pin in pins)pin.Dispose();pins.Clear();}}
}
