using System.Buffers.Binary;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Trace.RuntimeWitness.ControllerComposition;

// Host-local prerequisite under the trusted-parent/OS/CLR threat model. This
// joins pin selection and lifetime; it is NOT a runtime/source capability.
// Only version, process start identities and file/path digests cross the pipe.
internal sealed class ControllerParentLaunchLease : IDisposable
{
    readonly object sync=new();
    readonly ControllerHostLaunchLease selected;
    readonly NamedPipeClientStream channel;
    readonly ControllerHostFile[] files;
    readonly int pid,parent;
    readonly long ticks,parentTicks;
    bool revoked;
    internal string State=>Live?"OBSERVED":"UNVERIFIED";
    internal bool Live {get {lock(sync) {
        if(revoked)return false;
        try {
            if(!selected.Live||!ChannelLive(channel)||WindowsPeer.Server(channel)!=parent||
                WindowsPeer.Parent(pid)!=parent||WindowsPeer.Ticks(pid)!=ticks||WindowsPeer.Ticks(parent)!=parentTicks)revoked=true;
        } catch {revoked=true;}
        return !revoked;
    }}}
    internal ControllerParentLaunchLease(ControllerHostLaunchLease selected,string name,IReadOnlyList<ControllerHostFile> files)
    {
        this.selected=selected;
        channel=new NamedPipeClientStream(".",Endpoint(name)?name:throw Refuse(),PipeDirection.In,PipeOptions.Asynchronous);
        pid=Environment.ProcessId;
        try {
            var snapshot=files.ToArray();this.files=snapshot;
            if(!OperatingSystem.IsWindows()||!selected.Matches(snapshot))throw Refuse();
            ticks=WindowsPeer.Ticks(pid);parent=WindowsPeer.Parent(pid);parentTicks=WindowsPeer.Ticks(parent);
            channel.Connect(10000);
            if(WindowsPeer.Server(channel)!=parent)throw Refuse();
            using var deadline=new CancellationTokenSource(10000);
            byte[] expected=Transcript(snapshot,parentTicks,ticks),actual=new byte[expected.Length];
            channel.ReadExactlyAsync(actual,deadline.Token).AsTask().GetAwaiter().GetResult();
            if(!CryptographicOperations.FixedTimeEquals(actual,expected)||!Live)throw Refuse();
        } catch {Dispose();throw Refuse();}
    }
    // A borrowed binding can join another independently owned host lease only
    // for the same immutable selection and the authenticated S1 Receiver peer.
    internal bool Matches(ControllerHostLaunchLease host,int receiverPid,long receiverTicks)
    {
        lock(sync)return Live&&parent==receiverPid&&parentTicks==receiverTicks&&host.Matches(files);
    }
    internal static bool Endpoint(string name)=>name!=null&&name.Length is >0 and <=128&&
        name.All(c=>c is >= 'a' and <= 'z' or >= 'A' and <= 'Z' or >= '0' and <= '9' or '-' or '_');
    internal static byte[] Transcript(IReadOnlyList<ControllerHostFile> files,long parentTicks,long childTicks)
    {
        if(files.Count!=4)throw Refuse();
        byte[] result=new byte[273];result[0]=1;
        BinaryPrimitives.WriteInt64LittleEndian(result.AsSpan(1,8),parentTicks);
        BinaryPrimitives.WriteInt64LittleEndian(result.AsSpan(9,8),childTicks);
        for(int i=0;i<4;i++) {
            if(!Path.IsPathFullyQualified(files[i].File)||files[i].Sha256.Length!=64)throw Refuse();
            byte[] path=SHA256.HashData(Encoding.UTF8.GetBytes(Path.GetFullPath(files[i].File).ToUpperInvariant()));
            path.CopyTo(result,17+i*64);Convert.FromHexString(files[i].Sha256).CopyTo(result,49+i*64);
        }
        return result;
    }
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool PeekNamedPipe(SafePipeHandle handle,IntPtr buffer,uint size,IntPtr read,IntPtr available,IntPtr remaining);
    internal static bool ChannelLive(PipeStream pipe)
    {
        try{return pipe.IsConnected&&PeekNamedPipe(pipe.SafePipeHandle,IntPtr.Zero,0,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);}
        catch{return false;}
    }
    static InvalidOperationException Refuse()=>new("UNVERIFIED_RW_S2_PARENT_LAUNCH_BINDING");
    public void Dispose(){lock(sync){revoked=true;channel.Dispose();}}
}
