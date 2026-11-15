using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using Trace.ReceivingRequestSpike;

static class TcpProgram
{
    static int pass,fail;
    static void Check(bool value,string code) {if(value)pass++;else {fail++;Console.WriteLine("FAIL="+code);}}
    static async Task<int> Main(string[] args)
    {
        if(args.Length==2&&args[0]=="--child") {
            using var socket=new Socket(AddressFamily.InterNetwork,SocketType.Stream,ProtocolType.Tcp);
            await socket.ConnectAsync(IPAddress.Loopback,int.Parse(args[1]));
            Console.WriteLine("CONNECTED");await Console.In.ReadLineAsync();return 0;
        }
        var listener=new TcpListener(IPAddress.Loopback,0);listener.Start();
        try {
            int port=((IPEndPoint)listener.LocalEndpoint).Port;
            using var client=new Socket(AddressFamily.InterNetwork,SocketType.Stream,ProtocolType.Tcp);
            await client.ConnectAsync(IPAddress.Loopback,port);using var accepted=await listener.AcceptSocketAsync();
            var own=TcpProcessOwnership.Read(accepted);
            Check(own?.ServerPid==Environment.ProcessId&&own?.ClientPid==Environment.ProcessId,"EXACT_REVERSE_SOCKET_ROWS");
            Check(own?.ServerTicks==Process.GetCurrentProcess().StartTime.ToUniversalTime().Ticks,"OS_PROCESS_START_IDENTITY");
            var launch=new ProcessStartInfo(Environment.ProcessPath!) {UseShellExecute=false,RedirectStandardInput=true,RedirectStandardOutput=true,CreateNoWindow=true};
            launch.ArgumentList.Add(typeof(TcpProgram).Assembly.Location);launch.ArgumentList.Add("--child");launch.ArgumentList.Add(port.ToString());
            using var child=Process.Start(launch)!;
            try {
                using var other=await listener.AcceptSocketAsync();
                Check(await child.StandardOutput.ReadLineAsync()=="CONNECTED","ACTUAL_CHILD_CONNECT");
                var foreign=TcpProcessOwnership.Read(other);
                Check(foreign?.ServerPid==Environment.ProcessId&&foreign?.ClientPid==child.Id,"FOREIGN_PROCESS_DISTINGUISHED");
                Check(foreign?.ClientTicks==child.StartTime.ToUniversalTime().Ticks,"FOREIGN_PROCESS_START_IDENTITY");
                Check(TcpProcessOwnership.Read(accepted)==own,"CONCURRENT_INDEPENDENT_CONNECTION_PRESERVED");
                Check(foreign!=own,"SAME_LISTEN_PORT_IS_NOT_SAME_PEER");
                await child.StandardInput.WriteLineAsync("stop");await child.WaitForExitAsync();
                Check(TcpProcessOwnership.Read(other)==null,"CLOSED_PEER_CANNOT_REUSE_PORT_AUTHORITY");
            } finally {if(!child.HasExited){child.Kill(true);await child.WaitForExitAsync();}}
            accepted.Dispose();Check(TcpProcessOwnership.Read(accepted)==null,"DISPOSED_ACCEPTED_SOCKET_REFUSED");
            using var unconnected=new Socket(AddressFamily.InterNetwork,SocketType.Stream,ProtocolType.Tcp);
            Check(TcpProcessOwnership.Read(unconnected)==null,"UNCONNECTED_SOCKET_REFUSED");
            Check(TcpProcessOwnership.Read(listener.Server)==null,"LISTEN_PORT_REFUSED");
        } catch {fail++;Console.WriteLine("FAIL=TCP_FOCUS_EXCEPTION");}
        finally {listener.Stop();}
        Console.WriteLine($"TCP_PASS={pass};FAIL={fail};WRONG_CONFIRMED=0;PRODUCT_CLAIMS=0");return fail==0?0:1;
    }
}
