using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Runtime.Loader;
using System.Security.Cryptography;

namespace Trace.RuntimeWitness.ControllerComposition;

// Recipe INPUT selection only. Product admission independently rechecks hashes,
// actual loader identity, source rebuild and the lifetime of every file pin.
internal static class ControllerRuntimeCapture
{
    sealed record Candidate(string Path,AssemblyName Name,Guid Mvid,string Hash,FileStream Pin);

    internal static ControllerRuntimeInput[] Select(IEnumerable<string> files,string application)
    {
        var pins=new List<FileStream>();
        try {
            application=Path.GetFullPath(application);
            var groups=new Dictionary<string,List<Candidate>>(StringComparer.OrdinalIgnoreCase);
            foreach(string file in files.Select(Path.GetFullPath).Distinct(StringComparer.OrdinalIgnoreCase)) {
                if(string.Equals(file,application,StringComparison.OrdinalIgnoreCase))continue;
                var pin=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read);pins.Add(pin);
                using var pe=new PEReader(pin,PEStreamOptions.LeaveOpen);
                if(!pe.HasMetadata)continue; // native deployment image, not an AssemblyRef
                var metadata=pe.GetMetadataReader();
                if(!metadata.IsAssembly)throw Refuse();
                var name=AssemblyName.GetAssemblyName(file);
                pin.Position=0;
                var candidate=new Candidate(file,name,metadata.GetGuid(metadata.GetModuleDefinition().Mvid),
                    Convert.ToHexString(SHA256.HashData(pin)).ToLowerInvariant(),pin);
                if(!groups.TryGetValue(name.Name!,out var group))groups.Add(name.Name!,group=[]);
                group.Add(candidate);
            }
            var selected=new Dictionary<string,Candidate>(StringComparer.OrdinalIgnoreCase);
            foreach(var (name,group) in groups) {
                Assembly assembly;
                try {assembly=AssemblyLoadContext.Default.LoadFromAssemblyName(new AssemblyName(name));}
                catch(FileNotFoundException) {
                    // No host resolution: only one private candidate is allowed.
                    // Multiple files cannot be disambiguated by name/version/hash.
                    if(group.Count!=1)throw Refuse();
                    assembly=AssemblyLoadContext.Default.LoadFromAssemblyPath(group[0].Path);
                }
                if(assembly.IsDynamic||AssemblyLoadContext.GetLoadContext(assembly)!=AssemblyLoadContext.Default||
                    string.IsNullOrEmpty(assembly.Location))throw Refuse();
                string actual=Path.GetFullPath(assembly.Location);
                var match=group.SingleOrDefault(c=>string.Equals(c.Path,actual,StringComparison.OrdinalIgnoreCase));
                if(match==null||assembly.GetName().FullName!=match.Name.FullName||
                    assembly.ManifestModule.ModuleVersionId!=match.Mvid)throw Refuse();
                selected.Add(name,match);
            }
            // Take the inventory AFTER resolution. An ignored deployment alias
            // is safe only when no module with that identity/path was loaded in
            // this same process (including another AssemblyLoadContext).
            foreach(var (name,match) in selected) {
                var loaded=AppDomain.CurrentDomain.GetAssemblies()
                    .Where(a=>string.Equals(a.GetName().Name,name,StringComparison.OrdinalIgnoreCase)).ToArray();
                if(loaded.Length!=1||loaded[0].IsDynamic||
                    AssemblyLoadContext.GetLoadContext(loaded[0])!=AssemblyLoadContext.Default||
                    !string.Equals(loaded[0].Location,match.Path,StringComparison.OrdinalIgnoreCase)||
                    loaded[0].GetName().FullName!=match.Name.FullName||
                    loaded[0].ManifestModule.ModuleVersionId!=match.Mvid)throw Refuse();
                match.Pin.Position=0;
                if(Convert.ToHexString(SHA256.HashData(match.Pin)).ToLowerInvariant()!=match.Hash)throw Refuse();
            }
            return selected.OrderBy(p=>p.Key,StringComparer.Ordinal)
                .Select(p=>new ControllerRuntimeInput(p.Key,p.Value.Path,p.Value.Hash)).ToArray();
        } catch {throw Refuse();}
        finally {foreach(var pin in pins)pin.Dispose();}
    }
    static InvalidOperationException Refuse()=>new("UNVERIFIED_RW_S2_RECIPE_CAPTURE_RUNTIME_ALIAS");
}
