using System.Diagnostics;
using System.IO.Pipes;
using System.Security.Cryptography;

namespace Trace.RuntimeWitness.ControllerComposition;

// Trusted-parent prerequisite only. File selection/retention is not a runtime,
// loaded-module, compiler, source, S1, or browser capability certificate.
// Child output is drained and discarded; no arguments/environment are exported.
internal sealed class ControllerPinnedLaunchLease : IDisposable
{
    readonly object sync=new();
    readonly List<FileStream> pins=[];
    readonly int parent=Environment.ProcessId;
    readonly long parentTicks;
    Process? child;
    readonly ControllerHostFile[] selection=[];
    NamedPipeServerStream? binding;
    bool bindingIssued;
    bool revoked;
    internal int ChildPid {get;private set;}
    internal long ChildStartTicks {get;private set;}
    internal bool Live {get {lock(sync) {
        if(revoked)return false;
        try {
            if(child==null||child.HasExited||WindowsPeer.Parent(ChildPid)!=parent||
                WindowsPeer.Ticks(parent)!=parentTicks||WindowsPeer.Ticks(ChildPid)!=ChildStartTicks)revoked=true;
        } catch {revoked=true;}
        return !revoked;
    }}}
    internal int? ExitCode {get {lock(sync)return child?.HasExited==true?child.ExitCode:null;}}

    internal ControllerPinnedLaunchLease(ControllerHostFile host,ControllerHostFile image,
        ControllerHostFile configuration,ControllerHostFile dependencies,IReadOnlyList<string> arguments)
    {
        try {
            if(!OperatingSystem.IsWindows())throw Refuse("HOST_PROFILE");
            parentTicks=WindowsPeer.Ticks(parent);
            // Copy all caller inputs before acquiring pins. No callback or
            // mutable ProcessStartInfo crosses the pin -> creation boundary.
            string[] values=arguments.ToArray();
            if(values.Length>1024||values.Any(a=>a==null||a.Length>32768||a.Contains('\0')))throw Refuse("ARGUMENTS");
            string executable=PathOf(host.File),bootstrap=PathOf(image.File),config=PathOf(configuration.File),deps=PathOf(dependencies.File);
            selection=[host with {File=executable},image with {File=bootstrap},configuration with {File=config},dependencies with {File=deps}];
            if(!Path.GetFileName(executable).Equals("dotnet.exe",StringComparison.OrdinalIgnoreCase)||
                !bootstrap.EndsWith(".dll",StringComparison.OrdinalIgnoreCase)||
                !config.EndsWith(".runtimeconfig.json",StringComparison.OrdinalIgnoreCase)||
                !deps.EndsWith(".deps.json",StringComparison.OrdinalIgnoreCase)||
                new[]{executable,bootstrap,config,deps}.Distinct(StringComparer.OrdinalIgnoreCase).Count()!=4)throw Refuse("HOST_PROFILE");
            var start=new ProcessStartInfo(executable) {UseShellExecute=false,CreateNoWindow=true,
                RedirectStandardOutput=true,RedirectStandardError=true,WorkingDirectory=Path.GetDirectoryName(bootstrap)!};
            string[] allowed={"DOTNET_ROOT","DOTNET_ROOT_X64","DOTNET_HOST_PATH","DOTNET_MULTILEVEL_LOOKUP",
                "DOTNET_CLI_TELEMETRY_OPTOUT","DOTNET_SKIP_FIRST_TIME_EXPERIENCE","DOTNET_NOLOGO","DOTNET_CLI_HOME"};
            foreach(var pair in start.Environment) {
                if(string.IsNullOrEmpty(pair.Value))continue;
                bool runtime=pair.Key.StartsWith("DOTNET_",StringComparison.OrdinalIgnoreCase)||
                    pair.Key.StartsWith("COMPlus_",StringComparison.OrdinalIgnoreCase)||
                    pair.Key.StartsWith("CORECLR_",StringComparison.OrdinalIgnoreCase)||pair.Key.StartsWith("COR_",StringComparison.OrdinalIgnoreCase);
                if(runtime&&!allowed.Contains(pair.Key,StringComparer.OrdinalIgnoreCase))throw Refuse("ENVIRONMENT");
            }
            foreach(string arg in new[]{"exec","--runtimeconfig",config,"--depsfile",deps,bootstrap}.Concat(values))start.ArgumentList.Add(arg);
            // All four files are locked BEFORE Process.Start. Existing writers,
            // delete/replace handles and mismatched hashes fail before creation.
            foreach(var file in new[]{host,image,configuration,dependencies})Pin(file);
            if(File.Exists(Path.ChangeExtension(bootstrap,"runtimeconfig.dev.json")))throw Refuse("RESOLVER_PROFILE");
            child=Process.Start(start)??throw Refuse("START");
            // Never retain child diagnostics or application output as evidence.
            _=child.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
            _=child.StandardError.BaseStream.CopyToAsync(Stream.Null);
            ChildPid=child.Id;ChildStartTicks=child.StartTime.ToUniversalTime().Ticks;
            if(!Live)throw Refuse("CHILD_IDENTITY");
        } catch(InvalidOperationException error) when(error.Message.StartsWith("UNVERIFIED_RW_S2_PINNED_LAUNCH_",StringComparison.Ordinal)) {
            Dispose();throw;
        } catch {Dispose();throw Refuse("INPUT_OR_START");}
    }
    // An endpoint is issued once, only by the parent retaining the pre-creation
    // pins. Peer PID/start are obtained from the OS, never from child messages.
    internal async Task BindAsync(string name,CancellationToken cancellation)
    {
        NamedPipeServerStream channel;
        lock(sync) {
            if(!Live||bindingIssued||!ControllerParentLaunchLease.Endpoint(name))throw Refuse("BINDING");
            bindingIssued=true;
            try {channel=binding=WindowsPeer.Create(name);}
            catch {throw Refuse("BINDING");}
        }
        try {
            await channel.WaitForConnectionAsync(cancellation);
            lock(sync) {
                if(!Live||WindowsPeer.Client(channel)!=ChildPid||WindowsPeer.Ticks(WindowsPeer.Client(channel))!=ChildStartTicks)
                    throw Refuse("BINDING_PEER");
            }
            byte[] bytes=ControllerParentLaunchLease.Transcript(selection,parentTicks,ChildStartTicks);
            await channel.WriteAsync(bytes,cancellation);
            await channel.FlushAsync(cancellation);
            lock(sync)if(!Live)throw Refuse("BINDING");
        } catch {CloseBinding();throw Refuse("BINDING");}
    }
    internal void CloseBinding(){lock(sync){binding?.Dispose();binding=null;}}
    internal bool WaitForExit(int milliseconds) {
        lock(sync) {
            if(milliseconds is <0 or >60000)throw Refuse("WAIT");
            if(child==null)return true;
            if(!child.WaitForExit(milliseconds))return false;
            revoked=true;return true;
        }
    }
    static string PathOf(string file) {
        if(!Path.IsPathFullyQualified(file)||file.StartsWith("\\\\",StringComparison.Ordinal))throw Refuse("PATH");
        string path=Path.GetFullPath(file),root=Path.GetPathRoot(path)!;
        if(path[root.Length..].Contains(':')||path[root.Length..].Split(Path.DirectorySeparatorChar,Path.AltDirectorySeparatorChar)
            .Any(p=>p.EndsWith('.')||p.EndsWith(' ')))throw Refuse("PATH");
        for(string? part=path;part!=null;part=Path.GetDirectoryName(part))
            if((File.GetAttributes(part)&FileAttributes.ReparsePoint)!=0)throw Refuse("PATH");
        return path;
    }
    void Pin(ControllerHostFile file) {
        if(file.Sha256==null||file.Sha256.Length!=64||!file.Sha256.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f'))throw Refuse("HASH");
        var pin=new FileStream(PathOf(file.File),FileMode.Open,FileAccess.Read,FileShare.Read);pins.Add(pin);
        if(pin.Length>64*1024*1024)throw Refuse("LIMIT");
        if(Convert.ToHexString(SHA256.HashData(pin)).ToLowerInvariant()!=file.Sha256)throw Refuse("HASH");
    }
    static InvalidOperationException Refuse(string code)=>new("UNVERIFIED_RW_S2_PINNED_LAUNCH_"+code);
    public void Dispose() {
        lock(sync) {
            revoked=true;
            CloseBinding();
            // Never unlock launch inputs while our child may still consume them.
            // On a stop failure retain pins and permit a subsequent Dispose retry.
            if(child!=null) {
                try {if(!child.HasExited)child.Kill(entireProcessTree:true);if(!child.WaitForExit(10000))throw Refuse("STOP");}
                catch {throw Refuse("STOP");}
                child.Dispose();child=null;
            }
            foreach(var pin in pins)pin.Dispose();pins.Clear();
        }
    }
}
