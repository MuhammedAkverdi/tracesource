using System.IO.Pipes;
using System.Text.Json;
using System.Buffers.Binary;
using Trace.RuntimeWitness;

namespace Trace.RuntimeWitness.ControllerComposition;

// Read-only native subject channel. The peer receives observations; browser
// G1/root and authenticated launch admission must still close at consumption.
internal sealed record ControllerBrokerObservation(ulong Request, ulong Connection, uint Ordinal, ulong Invocation,
    Guid Mvid, int Token, string Document, string Hash, int Start, int Length, int ServerPid, long ServerTicks,
    int ClientPid, long ClientTicks, string Controller, string Action, string HttpMethod);
internal sealed record ControllerBrokerReply(ControllerBrokerObservation? Subject, int Gate);
internal static class ControllerBrokerWire
{
    internal static string Endpoint(Guid session, Guid process) => "trace-rw-s2-controller-" + session.ToString("N") + "-" + process.ToString("N");
    internal static async Task WriteAsync(Stream stream, byte[] bytes, CancellationToken cancel)
    {
        if (bytes.Length is < 1 or > 8192) throw new InvalidDataException();
        byte[] size = new byte[4]; BinaryPrimitives.WriteInt32LittleEndian(size, bytes.Length);
        await stream.WriteAsync(size, cancel); await stream.WriteAsync(bytes, cancel); await stream.FlushAsync(cancel);
    }
    internal static async Task<byte[]> ReadAsync(Stream stream, CancellationToken cancel)
    {
        byte[] size = new byte[4]; await stream.ReadExactlyAsync(size, cancel);
        int count = BinaryPrimitives.ReadInt32LittleEndian(size);
        if (count is < 1 or > 8192) throw new InvalidDataException();
        byte[] bytes = new byte[count]; await stream.ReadExactlyAsync(bytes, cancel); return bytes;
    }
}
