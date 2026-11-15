using System.Net;
using System.Net.Sockets;
using System.Reflection;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Connections.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Server.Kestrel.Transport.Sockets;
using Trace.ReceivingRequestSpike;

namespace Trace.RuntimeWitness.G8ResponseSpike;

// G8-only endpoint witness. It never changes K1's process-only peer type.
internal static class MvcSocketWitness
{
    const BindingFlags Flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
    internal static MvcSourceRegistration.Peer? Capture(ReceivingRequestRuntime receiver, HttpContext context)
    {
        try {
            ulong request = receiver.Owning(context); if (request == 0) return null;
            var protocol = NativeParserAuthority.Protocol;
            if (!protocol.IsInstanceOfType(context.Features) || context.Features.GetType().Assembly != protocol.Assembly) return null;
            var parser = protocol.GetField("_context", Flags)!.GetValue(context.Features)!;
            object? Member(string name) => parser.GetType().GetProperty(name, Flags)?.GetValue(parser) ?? parser.GetType().GetField(name, Flags)?.GetValue(parser);
            var features = Member("ConnectionFeatures") as IFeatureCollection;
            var feature = features?.Get<IConnectionSocketFeature>();
            var type = typeof(SocketTransportFactory).Assembly.GetType("Microsoft.AspNetCore.Server.Kestrel.Transport.Sockets.Internal.SocketConnection", true)!;
            if (feature?.GetType() != type || feature is not ConnectionContext connection ||
                !ReferenceEquals(features, connection.Features) || !ReferenceEquals(Member("Transport"), connection.Transport)) return null;
            var socket = type.GetField("_socket", Flags)!.GetValue(feature) as Socket;
            if (socket == null || !ReferenceEquals(socket, feature.Socket) ||
                socket.LocalEndPoint is not IPEndPoint local || socket.RemoteEndPoint is not IPEndPoint remote ||
                local.AddressFamily != AddressFamily.InterNetwork || !IPAddress.IsLoopback(local.Address) || !IPAddress.IsLoopback(remote.Address)) return null;
            var peer = TcpProcessOwnership.Read(socket);
            if (peer == null || receiver.Owning(context) != request || socket.SafeHandle.IsClosed ||
                !local.Equals(socket.LocalEndPoint) || !remote.Equals(socket.RemoteEndPoint)) return null;
            return new(peer.Value.ServerPid, peer.Value.ServerTicks, peer.Value.ClientPid, peer.Value.ClientTicks,
                local.Address.ToString(), local.Port, remote.Address.ToString(), remote.Port);
        } catch { return null; }
    }
    internal static bool MatchesDocument(MvcSourceRegistration.Peer peer, Uri document, string? responseAddress, int responsePort) =>
        document.Scheme == "http" && document.IsLoopback && document.UserInfo.Length == 0 &&
        document.Port == peer.ServerPort && responsePort == peer.ServerPort &&
        IPAddress.TryParse(responseAddress, out var ip) && IPAddress.IsLoopback(ip) && ip.ToString() == peer.ServerAddress &&
        (document.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase) ||
            IPAddress.TryParse(document.Host, out var host) && host.Equals(ip));

}
