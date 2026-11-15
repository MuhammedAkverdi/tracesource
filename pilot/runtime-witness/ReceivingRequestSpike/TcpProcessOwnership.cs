using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;

namespace Trace.ReceivingRequestSpike;

// OS observation only. Exact reverse ESTABLISHED rows, never a listening port
// or an address supplied by HttpContext/features. Addresses stay ephemeral.
internal readonly record struct TcpProcessPeer(int ServerPid,long ServerTicks,int ClientPid,long ClientTicks);
internal static class TcpProcessOwnership
{
    internal static bool ProcessesMatch(TcpProcessPeer peer)
    {
        try { return peer.ServerPid==Environment.ProcessId&&Ticks(peer.ServerPid)==peer.ServerTicks&&
            Ticks(peer.ClientPid)==peer.ClientTicks; }
        catch { return false; }
    }
    internal static TcpProcessPeer? Read(Socket accepted)
    {
        try {
            if (!OperatingSystem.IsWindows() || accepted.SafeHandle.IsInvalid || accepted.SafeHandle.IsClosed ||
                accepted.SocketType != SocketType.Stream || accepted.ProtocolType != ProtocolType.Tcp ||
                accepted.LocalEndPoint is not IPEndPoint local || accepted.RemoteEndPoint is not IPEndPoint remote ||
                local.AddressFamily != AddressFamily.InterNetwork || remote.AddressFamily != AddressFamily.InterNetwork ||
                !IPAddress.IsLoopback(local.Address) || !IPAddress.IsLoopback(remote.Address)) return null;
            int server = Environment.ProcessId;
            long serverTicks = Ticks(server);
            var first = ReadRows(local, remote, server);
            if (first == null) return null;
            var peer = new TcpProcessPeer(server, serverTicks, first.Value, Ticks(first.Value));
            // Re-read after process identity. A missing/ambiguous/reassigned row,
            // closed socket or PID reuse during either sample is unavailable.
            if (ReadRows(local, remote, server) != peer.ClientPid || Ticks(server) != peer.ServerTicks ||
                Ticks(peer.ClientPid) != peer.ClientTicks || accepted.SafeHandle.IsClosed ||
                !local.Equals(accepted.LocalEndPoint) || !remote.Equals(accepted.RemoteEndPoint)) return null;
            return peer;
        } catch { return null; }
    }
    static int? ReadRows(IPEndPoint local,IPEndPoint remote,int server)
    {
        uint size=0;
        uint code=GetExtendedTcpTable(IntPtr.Zero,ref size,false,2,5,0);
        if(code!=122 || size is <4 or >16777216)return null;
        IntPtr buffer=Marshal.AllocHGlobal(checked((int)size));
        try {
            if(GetExtendedTcpTable(buffer,ref size,false,2,5,0)!=0)return null;
            uint count=unchecked((uint)Marshal.ReadInt32(buffer));
            if(count>100000 || 4UL+count*24UL>size)return null;
            int own=0,reverse=0,client=0;
            for(int i=0;i<count;i++) {
                IntPtr row=IntPtr.Add(buffer,4+i*24);
                if(Marshal.ReadInt32(row)!=5)continue;
                uint la=unchecked((uint)Marshal.ReadInt32(row,4)),ra=unchecked((uint)Marshal.ReadInt32(row,12));
                int lp=Port(unchecked((uint)Marshal.ReadInt32(row,8))),rp=Port(unchecked((uint)Marshal.ReadInt32(row,16)));
                int pid=Marshal.ReadInt32(row,20);
                if(Address(local.Address)==la&&local.Port==lp&&Address(remote.Address)==ra&&remote.Port==rp) {
                    if(pid!=server)return null;
                    own++;
                }
                if(Address(remote.Address)==la&&remote.Port==lp&&Address(local.Address)==ra&&local.Port==rp) {reverse++;client=pid;}
            }
            return own==1&&reverse==1&&client>0 ? client : null;
        } finally {Marshal.FreeHGlobal(buffer);}
    }
    static uint Address(IPAddress address)=>BitConverter.ToUInt32(address.GetAddressBytes());
    static int Port(uint port)=>(int)(((port&255)<<8)|((port>>8)&255));
    static long Ticks(int pid) {using var p=Process.GetProcessById(pid);return p.StartTime.ToUniversalTime().Ticks;}
    [DllImport("iphlpapi.dll",SetLastError=true)] static extern uint GetExtendedTcpTable(IntPtr table,ref uint size,bool order,uint family,uint tableClass,uint reserved);
}
