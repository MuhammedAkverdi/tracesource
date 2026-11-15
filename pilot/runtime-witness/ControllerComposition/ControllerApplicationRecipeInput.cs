using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Trace.RuntimeWitness.ControllerComposition;

// Local build input only, NEVER a serialized proof. Rebuild and actual loader
// admission independently verify every input. No customer MSBuild/restore runs.
internal sealed class ControllerApplicationRecipeInput : IDisposable
{
    internal sealed record Manifest(string Root,ControllerSourceInput[] Sources,ControllerReferenceInput[] References,
        ControllerCompilerProfile Profile,string Image,string Symbols,ControllerRuntimeInput[] Runtime);
    readonly FileStream pin;
    internal ControllerApplicationRecipe Recipe {get;}
    ControllerApplicationRecipeInput(FileStream pin,Manifest input)
    {
        this.pin=pin;
        Recipe=new(input.Root,input.Sources,input.References,input.Profile,input.Image,input.Symbols,input.Runtime);
    }
    internal static ControllerApplicationRecipeInput Open(string path)
    {
        FileStream? pin=null;
        try {
            if(!Path.IsPathFullyQualified(path)||path.StartsWith("\\\\",StringComparison.Ordinal))throw Refuse();
            path=Path.GetFullPath(path);
            string suffix=path[Path.GetPathRoot(path)!.Length..];
            if(suffix.Contains(':')||suffix.Split(Path.DirectorySeparatorChar,Path.AltDirectorySeparatorChar)
                .Any(p=>p.EndsWith('.')||p.EndsWith(' ')))throw Refuse();
            for(string? part=path;part!=null;part=Path.GetDirectoryName(part))
                if((File.GetAttributes(part)&FileAttributes.ReparsePoint)!=0)throw Refuse();
            pin=new(path,FileMode.Open,FileAccess.Read,FileShare.Read);
            if(pin.Length is <1 or >524288)throw Refuse();
            var options=new JsonSerializerOptions {UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow,MaxDepth=12};
            using var document=JsonDocument.Parse(pin,new JsonDocumentOptions {MaxDepth=12});
            Unique(document.RootElement);
            var input=document.RootElement.Deserialize<Manifest>(options)??throw Refuse();
            if(input.Sources==null||input.References==null||input.Runtime==null||input.Profile?.Defines==null||
                !Path.IsPathFullyQualified(input.Root)||!Path.IsPathFullyQualified(input.Image)||!Path.IsPathFullyQualified(input.Symbols)||
                input.Sources.Any(x=>x==null)||input.References.Any(x=>x==null)||input.Runtime.Any(x=>x==null)||
                (input.Profile.Replay!=null&&(input.Profile.Replay.Arguments==null||input.Profile.Replay.Generated==null||
                    input.Profile.Replay.Arguments.Any(x=>x==null)||input.Profile.Replay.Generated.Any(x=>x==null))))throw Refuse();
            return new(pin,input);
        } catch {pin?.Dispose();throw Refuse();}
    }
    static void Unique(JsonElement value)
    {
        if(value.ValueKind==JsonValueKind.Object) {
            var names=new HashSet<string>(StringComparer.Ordinal);
            foreach(var property in value.EnumerateObject()) {
                if(!names.Add(property.Name))throw Refuse();Unique(property.Value);
            }
        } else if(value.ValueKind==JsonValueKind.Array)foreach(var item in value.EnumerateArray())Unique(item);
    }
    internal static ControllerHostFile Pin(string path)=>new(path,
        Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(path))).ToLowerInvariant());
    static InvalidOperationException Refuse()=>new("UNVERIFIED_RW_S2_APPLICATION_RECIPE_INPUT");
    public void Dispose()=>pin.Dispose();
}
