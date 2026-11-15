using System.IO.Pipes;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Runtime.InteropServices;
using System.Runtime.Loader;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

namespace Trace.RuntimeWitness.ControllerComposition;

// Host-local bridge to the existing pinned S1 hook ABI. This does not change
// hello.entryMvid: it still names Assembly.GetEntryAssembly (the bootstrap).
// Pins are launch inputs, not capability certificates. No wire/JSON admission
// or product CONFIRMED is supplied by this bridge. Same-CLR code injection is
// outside S1's trust model; private hook state alone is not an external proof.
internal sealed class ControllerBootstrapLease : IDisposable,IControllerSourceLease
{
    readonly object sync=new();
    readonly ControllerEntryLease entry;
    readonly Module bootstrap;
    readonly Type hook;
    readonly NamedPipeClientStream pipe;
    readonly int pid,receiverPid;
    readonly long ticks,receiverTicks;
    readonly string session,instance;
    readonly List<FileStream> pins=[];
    bool revoked;
    internal Guid Session=>Guid.Parse(session);
    internal Guid ProcessInstance=>Guid.Parse(instance);
    internal bool MatchesParent(ControllerParentLaunchLease parent,ControllerHostLaunchLease host)
        =>Live&&parent.Matches(host,receiverPid,receiverTicks)&&Live;
    internal string State=>Live?"OBSERVED":"UNVERIFIED";
    internal bool Live {get {lock(sync) {
        if(revoked)return false;
        try {
            if(!entry.Live||!ReferenceEquals(Assembly.GetEntryAssembly()?.ManifestModule,bootstrap)||
                !ReferenceEquals(Value("Pipe"),pipe)||!ChannelLive(pipe)||Value("Admitted") is not true||Value("Stopped") is not false||
                !Equals(Value("Session"),session)||!Equals(Value("Instance"),instance)||
                Environment.ProcessId!=pid||WindowsPeer.Ticks(pid)!=ticks||WindowsPeer.Parent(pid)!=receiverPid||
                WindowsPeer.Server(pipe)!=receiverPid||WindowsPeer.Ticks(receiverPid)!=receiverTicks)revoked=true;
        } catch {revoked=true;}
        return !revoked;
    }}}
    bool IControllerSourceLease.Live=>Live;
    ControllerSourceSubject? IControllerSourceLease.Subject(MethodInfo method)
    {
        lock(sync) {
            if(!Live)return null;
            var subject=((IControllerSourceLease)entry).Subject(method);
            return Live?subject:null;
        }
    }
    ControllerAsyncSourceSubject? IControllerSourceLease.AsyncSubject(MethodInfo method)
    {
        lock(sync) {
            if(!Live)return null;
            var subject=((IControllerSourceLease)entry).AsyncSubject(method);
            return Live?subject:null;
        }
    }
    internal ControllerBootstrapLease(ControllerEntryLease entry,Module bootstrap,Assembly s1Hook,
        string hookPin,string bootstrapPin,string receiverPath,string receiverPin)
    {
        this.entry=entry;this.bootstrap=bootstrap;
        try {
            if(!entry.Live||!ReferenceEquals(Assembly.GetEntryAssembly()?.ManifestModule,bootstrap)||
                ReferenceEquals(entry.Assembly.ManifestModule,bootstrap)||
                AssemblyLoadContext.GetLoadContext(s1Hook)!=AssemblyLoadContext.Default||
                s1Hook.GetName().Name!="TraceRuntimeWitnessHook")throw Refuse();
            Pin(s1Hook.Location,hookPin);Pin(bootstrap.Assembly.Location,bootstrapPin);Pin(receiverPath,receiverPin);
            using(var image=File.OpenRead(receiverPath))using(var pe=new PEReader(image)) {
                var metadata=pe.GetMetadataReader();
                if(metadata.GetString(metadata.GetAssemblyDefinition().Name)!="TraceRuntimeWitnessReceiver")throw Refuse();
            }
            hook=s1Hook.GetType("StartupHook",throwOnError:true)!;
            // Only read the exact pinned S1 implementation; listener/event names
            // and user-created objects cannot implement this contract.
            pipe=Value("Pipe") as NamedPipeClientStream??throw Refuse();
            session=Value("Session") as string??throw Refuse();instance=Value("Instance") as string??throw Refuse();
            if(!Guid.TryParseExact(session,"D",out var s)||s==Guid.Empty||
                !Guid.TryParseExact(instance,"D",out var i)||i==Guid.Empty)throw Refuse();
            pid=Environment.ProcessId;ticks=WindowsPeer.Ticks(pid);
            receiverPid=WindowsPeer.Server(pipe);receiverTicks=WindowsPeer.Ticks(receiverPid);
            if(!WindowsPeer.Mapped(receiverPid,Path.GetFullPath(receiverPath))||!Live)throw Refuse();
        } catch {Dispose();throw Refuse();}
    }
    object? Value(string name)=>hook.GetField(name,BindingFlags.NonPublic|BindingFlags.Static)?.GetValue(null);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool PeekNamedPipe(SafePipeHandle handle,IntPtr buffer,uint size,IntPtr read,IntPtr available,IntPtr remaining);
    // IsConnected alone can stay true after the server closes an idle channel.
    // Peek checks the OS handle without reading auth material or consuming data.
    internal static bool ChannelLive(NamedPipeClientStream channel)
    {
        try {return channel.IsConnected&&PeekNamedPipe(channel.SafePipeHandle,IntPtr.Zero,0,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);}
        catch {return false;}
    }
    void Pin(string path,string hash)
    {
        if(hash==null||hash.Length!=64||!hash.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f')||
            !Path.IsPathFullyQualified(path)||path.StartsWith("\\\\",StringComparison.Ordinal))throw Refuse();
        path=Path.GetFullPath(path);
        if(path[(Path.GetPathRoot(path)?.Length??0)..].Contains(':'))throw Refuse();
        for(string? parent=path;parent!=null;parent=Path.GetDirectoryName(parent))
            if((File.GetAttributes(parent)&FileAttributes.ReparsePoint)!=0)throw Refuse();
        var pin=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);pins.Add(pin);
        if(Convert.ToHexString(SHA256.HashData(pin)).ToLowerInvariant()!=hash)throw Refuse();
    }
    static InvalidOperationException Refuse()=>new("UNVERIFIED_RW_S2_BOOTSTRAP_BINDING");
    public void Dispose(){lock(sync){revoked=true;foreach(var pin in pins)pin.Dispose();pins.Clear();}}
}
