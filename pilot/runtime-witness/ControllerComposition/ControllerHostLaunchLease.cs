using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;

namespace Trace.RuntimeWitness.ControllerComposition;

internal sealed record ControllerHostFile(string File,string Sha256);

// Host-selected bootstrap configuration only. This does not certify the host,
// native/runtime implementation, application source, or lazy dependency graph.
// Never export the command line, environment values, JSON, or exception text.
internal sealed class ControllerHostLaunchLease : IDisposable
{
    readonly object sync=new();
    readonly List<FileStream> pins=[];
    readonly Assembly bootstrap;
    readonly string deps;
    readonly ControllerHostFile[] selection;
    bool closed;
    internal bool Live {
        get {lock(sync) {
            if(closed)return false;
            try {
                if(!ReferenceEquals(Assembly.GetEntryAssembly(),bootstrap)||!SelectedDeps().Contains(deps,StringComparer.OrdinalIgnoreCase))closed=true;
            } catch {closed=true;}
            return !closed;
        }}
    }
    internal ControllerHostLaunchLease(ControllerHostFile image,ControllerHostFile configuration,ControllerHostFile dependencies)
    {
        selection=[image,configuration,dependencies];
        bootstrap=Assembly.GetEntryAssembly()??throw Refuse("BOOTSTRAP");deps="";
        try {
            if(!OperatingSystem.IsWindows()||Environment.ProcessPath==null||
                !Path.GetFileName(Environment.ProcessPath).Equals("dotnet.exe",StringComparison.OrdinalIgnoreCase))throw Refuse("HOST_PROFILE");
            // These affect host resolution before managed code starts. A caller
            // supplying three pins cannot hide an additional resolver input.
            foreach(string name in new[]{"DOTNET_ADDITIONAL_DEPS","DOTNET_SHARED_STORE"})
                if(!string.IsNullOrEmpty(Environment.GetEnvironmentVariable(name)))throw Refuse("RESOLVER_PROFILE");
            var args=NativeArguments();int at=1;string? selectedConfig=null,selectedDeps=null;
            // The pinned S1 Receiver uses this exact servicing-only command.
            // Other host switches and resolver overrides remain unsupported.
            if(at<args.Length&&args[at]=="--roll-forward") {
                if(at+2>=args.Length||args[at+1]!="LatestPatch")throw Refuse("COMMAND_PROFILE");
                foreach(string name in new[]{"DOTNET_ROLL_FORWARD","DOTNET_ROLL_FORWARD_TO_PRERELEASE","DOTNET_ROLL_FORWARD_ON_NO_CANDIDATE_FX"})
                    if(!string.IsNullOrEmpty(Environment.GetEnvironmentVariable(name)))throw Refuse("RESOLVER_PROFILE");
                at+=2;
            }
            if(at<args.Length&&args[at]=="exec") {
                at++;
                while(at<args.Length&&args[at].StartsWith("--",StringComparison.Ordinal)) {
                    string option=args[at++];if(at>=args.Length)throw Refuse("COMMAND_PROFILE");
                    string value=Absolute(args[at++]);
                    if(option=="--runtimeconfig"&&selectedConfig==null)selectedConfig=value;
                    else if(option=="--depsfile"&&selectedDeps==null)selectedDeps=value;
                    else throw Refuse("COMMAND_PROFILE");
                }
            }
            if(at>=args.Length||args[at].StartsWith("--",StringComparison.Ordinal))throw Refuse("COMMAND_PROFILE");
            string selectedImage=Absolute(args[at]);
            selectedConfig??=Path.ChangeExtension(selectedImage,"runtimeconfig.json");
            selectedDeps??=Path.ChangeExtension(selectedImage,"deps.json");
            if(!Same(selectedImage,image.File)||!Same(selectedConfig,configuration.File)||!Same(selectedDeps,dependencies.File)||
                !Same(bootstrap.Location,selectedImage))throw Refuse("SELECTION");
            // Receiver starts the OS-resolved executable with the literal
            // command name "dotnet". Its argv[0] is not an absolute file path.
            // Environment.ProcessPath still identifies the actual OS image;
            // this selection lease does not certify that image's code origin.
            if(args[0]!="dotnet"&&!Same(Absolute(args[0]),Environment.ProcessPath))throw Refuse("HOST_PROFILE");
            var hostDeps=SelectedDeps();deps=selectedDeps;
            if(hostDeps.Count(p=>Same(p,deps))!=1)throw Refuse("DEPS_SELECTION");
            byte[] code=Pin(image);using(var pe=new System.Reflection.PortableExecutable.PEReader(new MemoryStream(code,false))) {
                var metadata=System.Reflection.Metadata.PEReaderExtensions.GetMetadataReader(pe);
                if(metadata.GetGuid(metadata.GetModuleDefinition().Mvid)!=bootstrap.ManifestModule.ModuleVersionId)throw Refuse("BOOTSTRAP");
            }
            using var config=Json(configuration);var root=config.RootElement;
            Only(root,"runtimeOptions");var options=root.GetProperty("runtimeOptions");
            Only(options,"tfm","framework","frameworks","configProperties");
            if(options.GetProperty("tfm").GetString()!="net"+Environment.Version.Major+".0")throw Refuse("RUNTIME_PROFILE");
            bool single=options.TryGetProperty("framework",out var framework),many=options.TryGetProperty("frameworks",out var frameworks);
            if(single==many)throw Refuse("RUNTIME_PROFILE");
            var declared=single?new[]{framework}:frameworks.EnumerateArray().ToArray();
            var seen=new HashSet<string>(StringComparer.Ordinal);
            foreach(var item in declared) {
                Only(item,"name","version");string name=item.GetProperty("name").GetString()!;
                if(!seen.Add(name)||!Version.TryParse(item.GetProperty("version").GetString(),out var requested)||requested.Major!=Environment.Version.Major||requested.Minor!=0)
                    throw Refuse("RUNTIME_PROFILE");
                string runtime=name switch {"Microsoft.NETCore.App"=>typeof(object).Assembly.Location,
                    "Microsoft.AspNetCore.App"=>typeof(Microsoft.AspNetCore.Mvc.ControllerBase).Assembly.Location,_=>throw Refuse("RUNTIME_PROFILE")};
                string directory=Path.GetDirectoryName(runtime)!;
                if(Path.GetFileName(Path.GetDirectoryName(directory))!=name||!Version.TryParse(Path.GetFileName(directory),out var actual)||
                    actual.Major!=requested.Major||actual.Minor!=requested.Minor||actual<requested)throw Refuse("RUNTIME_PROFILE");
                string frameworkDeps=Path.Combine(directory,name+".deps.json");
                if(hostDeps.Count(p=>Same(p,frameworkDeps))!=1)throw Refuse("DEPS_SELECTION");
            }
            if(!seen.Contains("Microsoft.NETCore.App"))throw Refuse("RUNTIME_PROFILE");
            // Default additional probing inputs are not part of this bounded
            // profile. Framework host files are independently certified later.
            if(hostDeps.Length!=seen.Count+1||File.Exists(Path.ChangeExtension(selectedImage,"runtimeconfig.dev.json")))throw Refuse("RESOLVER_PROFILE");
            if(options.TryGetProperty("configProperties",out var properties)) {
                foreach(var property in properties.EnumerateObject()) {
                    object? actual=AppContext.GetData(property.Name);
                    // Native host exposes boolean config values as strings on
                    // supported CLR9; compare their typed semantics, not JSON
                    // spelling. Other config types remain outside this profile.
                    if(property.Value.ValueKind is not (JsonValueKind.True or JsonValueKind.False)||
                        !bool.TryParse(actual?.ToString(),out bool selected)||selected!=property.Value.GetBoolean())throw Refuse("CONFIG_PROPERTY");
                }
            }
            using var dependency=Json(dependencies);var document=dependency.RootElement;
            Only(document,"runtimeTarget","compilationOptions","targets","libraries");
            string target=".NETCoreApp,Version=v"+Environment.Version.Major+".0";
            if(document.GetProperty("runtimeTarget").GetProperty("name").GetString()!=target)throw Refuse("DEPS_PROFILE");
            // SDK deps library version can omit the fourth assembly component.
            var candidates=document.GetProperty("targets").GetProperty(target).EnumerateObject()
                .Where(p=>p.Name.StartsWith(bootstrap.GetName().Name+"/",StringComparison.Ordinal)).ToArray();
            if(candidates.Length!=1||!Version.TryParse(candidates[0].Name[(bootstrap.GetName().Name!.Length+1)..],out var version)||
                version.Major!=bootstrap.GetName().Version!.Major||version.Minor!=bootstrap.GetName().Version!.Minor||
                version.Build!=bootstrap.GetName().Version!.Build||
                !candidates[0].Value.GetProperty("runtime").TryGetProperty(Path.GetFileName(selectedImage),out _))throw Refuse("DEPS_IDENTITY");
        } catch(InvalidOperationException error) when(error.Message.StartsWith("UNVERIFIED_RW_S2_HOST_LAUNCH_",StringComparison.Ordinal)) {Dispose();throw;}
        catch {Dispose();throw Refuse("PROFILE");}
    }
    internal bool Matches(IReadOnlyList<ControllerHostFile> files)
    {
        lock(sync)return Live&&files.Count==4&&Same(files[0].File,Environment.ProcessPath!)&&
            Enumerable.Range(0,3).All(i=>Same(selection[i].File,files[i+1].File)&&selection[i].Sha256==files[i+1].Sha256);
    }
    static string[] SelectedDeps()=>((string?)AppContext.GetData("APP_CONTEXT_DEPS_FILES")??"").Split(';',StringSplitOptions.RemoveEmptyEntries).Select(Absolute).ToArray();
    static string Absolute(string file) {
        if(!Path.IsPathFullyQualified(file)||file.StartsWith("\\\\",StringComparison.Ordinal))throw Refuse("PATH");
        string path=Path.GetFullPath(file);
        if(path[(Path.GetPathRoot(path)?.Length??0)..].Contains(':'))throw Refuse("PATH");
        for(string? part=path;part!=null;part=Path.GetDirectoryName(part))
            if((File.GetAttributes(part)&FileAttributes.ReparsePoint)!=0)throw Refuse("PATH");
        return path;
    }
    static bool Same(string a,string b)=>string.Equals(Path.GetFullPath(a),Path.GetFullPath(b),StringComparison.OrdinalIgnoreCase);
    byte[] Pin(ControllerHostFile file) {
        if(file.Sha256==null||file.Sha256.Length!=64||!file.Sha256.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f'))throw Refuse("HASH");
        var stream=new FileStream(Absolute(file.File),FileMode.Open,FileAccess.Read,FileShare.Read);pins.Add(stream);
        if(stream.Length>64*1024*1024)throw Refuse("LIMIT");using var memory=new MemoryStream();stream.CopyTo(memory);byte[] bytes=memory.ToArray();
        if(Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant()!=file.Sha256)throw Refuse("HASH");return bytes;
    }
    JsonDocument Json(ControllerHostFile file) {
        byte[] bytes=Pin(file);if(bytes.Length>4*1024*1024)throw Refuse("LIMIT");
        var document=JsonDocument.Parse(bytes,new JsonDocumentOptions {MaxDepth=32});
        try {Unique(document.RootElement);return document;}catch {document.Dispose();throw;}
    }
    static void Unique(JsonElement value) {
        if(value.ValueKind==JsonValueKind.Object) {
            var seen=new HashSet<string>(StringComparer.Ordinal);
            foreach(var property in value.EnumerateObject()) {if(!seen.Add(property.Name))throw Refuse("JSON_DUPLICATE");Unique(property.Value);}
        } else if(value.ValueKind==JsonValueKind.Array)foreach(var item in value.EnumerateArray())Unique(item);
    }
    static void Only(JsonElement value,params string[] names) {
        foreach(var property in value.EnumerateObject())if(!names.Contains(property.Name,StringComparer.Ordinal))throw Refuse("PROFILE");
    }
    static string[] NativeArguments() {
        IntPtr list=CommandLineToArgvW(GetCommandLineW(),out int count);if(list==IntPtr.Zero)throw Refuse("COMMAND_PROFILE");
        try {
            if(count is <2 or >1024)throw Refuse("COMMAND_PROFILE");
            return Enumerable.Range(0,count).Select(i=>Marshal.PtrToStringUni(Marshal.ReadIntPtr(list,i*IntPtr.Size))??throw Refuse("COMMAND_PROFILE")).ToArray();
        }
        finally {LocalFree(list);}
    }
    static InvalidOperationException Refuse(string code)=>new("UNVERIFIED_RW_S2_HOST_LAUNCH_"+code);
    public void Dispose(){lock(sync){closed=true;foreach(var pin in pins)pin.Dispose();pins.Clear();}}
    [DllImport("kernel32.dll")]static extern IntPtr GetCommandLineW();
    [DllImport("shell32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr CommandLineToArgvW(IntPtr commandLine,out int count);
    [DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr memory);
}
