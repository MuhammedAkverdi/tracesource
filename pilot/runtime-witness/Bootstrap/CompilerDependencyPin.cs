using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Xml.Linq;

// The embedded manifest is part of the pinned Bootstrap image. A dependency
// name/version alone cannot admit different bytes, including another SDK build.
internal sealed class CompilerDependencyPin : IDisposable
{
    internal const string Code="UNVERIFIED_RW_S2_BOOTSTRAP_COMPILER_PIN";
    readonly List<FileStream> leases=[];
    internal static CompilerDependencyPin Open(string directory,bool verifyLoaded=true)
    {
        var pin=new CompilerDependencyPin();
        try {
            using var manifest=typeof(CompilerDependencyPin).Assembly.GetManifestResourceStream("Trace.CompilerDependencies")!;
            var items=XDocument.Load(manifest).Descendants("TraceCompilerDependency").ToArray();
            if(items.Length!=3)throw new InvalidOperationException(Code);
            foreach(var item in items) {
                string fullName=item.Element("FullName")!.Value;
                var name=new AssemblyName(fullName);
                string path=Path.GetFullPath(Path.Combine(directory,name.Name+".dll"));
                var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);
                pin.leases.Add(file);
                if(Convert.ToHexString(SHA256.HashData(file)).ToLowerInvariant()!=item.Element("Sha256")!.Value||
                    AssemblyName.GetAssemblyName(path).FullName!=fullName)throw new InvalidOperationException(Code);
                if(verifyLoaded) {
                    var assembly=AssemblyLoadContext.Default.LoadFromAssemblyName(name);
                    if(assembly.FullName!=fullName||!Path.GetFullPath(assembly.Location).Equals(path,StringComparison.OrdinalIgnoreCase)||
                        AssemblyLoadContext.All.SelectMany(c=>c.Assemblies).Count(a=>a.GetName().Name==name.Name)!=1)
                        throw new InvalidOperationException(Code);
                }
            }
            return pin;
        } catch {pin.Dispose();throw new InvalidOperationException(Code);}
    }
    public void Dispose(){foreach(var file in leases)file.Dispose();leases.Clear();}
}
