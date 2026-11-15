using System.IO.Pipes;
using System.Security.Cryptography;
using Trace.RuntimeWitness;
using Trace.RuntimeWitness.ControllerComposition;

namespace Trace.RuntimeWitness.G8ResponseSpike;

// Separate protocol and endpoint: this channel cannot issue controller subjects.
// No source text, response bytes, credentials or serialized proof cross it.
internal static class MvcSourceWire
{
    internal static string Endpoint(Guid session, Guid process) => "trace-g8-mvc-" + session.ToString("N") + "-" + process.ToString("N");
    internal static byte[] Encode(Action<BinaryWriter> write) { using var s = new MemoryStream(); using var w = new BinaryWriter(s); write(w); w.Flush(); return s.ToArray(); }
    internal static BinaryReader Reader(byte[] bytes) => new(new MemoryStream(bytes, false));
    internal static void End(BinaryReader r) { if (r.BaseStream.Position != r.BaseStream.Length) throw new InvalidDataException(); }
    internal static void Mapping(BinaryWriter w, MvcSourceRegistration.Mapping m) {
        var o = m.Opening;
        w.Write(o.Identifier); w.Write(o.SourceHash); w.Write(o.SourceStart); w.Write(o.SourceLength);
        w.Write(o.ByteStart); w.Write(o.ByteLength); w.Write(o.Render); w.Write(o.Page); w.Write(o.Site); w.Write(o.EmitterOccurrence); w.Write(o.Occurrence);
        w.Write(m.StartLine); w.Write(m.StartColumn); w.Write(m.EndLine); w.Write(m.EndColumn);
    }
    internal static MvcSourceRegistration.Mapping Mapping(BinaryReader r) => new(
        new(r.ReadString(), r.ReadString(), r.ReadInt32(), r.ReadInt32(), r.ReadInt64(), r.ReadInt64(), r.ReadInt64(), r.ReadInt64(), r.ReadInt32(), r.ReadInt64(), r.ReadInt32()),
        r.ReadInt32(), r.ReadInt32(), r.ReadInt32(), r.ReadInt32());
}

internal sealed class MvcSourceChannel : IDisposable
{
    readonly NamedPipeServerStream pipe;
    readonly CancellationTokenSource cancel = new();
    readonly Func<bool> live;
    readonly OwnedMvcRazorRegistration registration;
    readonly Dictionary<Guid, (byte[] Hash, OwnedMvcRazorRegistration.Proof Proof)> proofs = [];
    readonly Task serving;
    readonly int capacity;
    internal MvcSourceChannel(Guid session, Guid process, OwnedMvcRazorRegistration registration, Func<bool> live, int capacity = 256) {
        if (capacity is < 1 or > 256) throw new ArgumentOutOfRangeException(nameof(capacity));
        this.capacity = capacity;
        this.registration = registration; this.live = live;
        pipe = WindowsPeer.Create(MvcSourceWire.Endpoint(session, process)); serving = ServeAsync();
    }
    async Task ServeAsync() {
        while (!cancel.IsCancellationRequested) {
        try {
            await pipe.WaitForConnectionAsync(cancel.Token).ConfigureAwait(false);
            int client = WindowsPeer.Client(pipe); long ticks = WindowsPeer.Ticks(client);
            while (!cancel.IsCancellationRequested) {
                var request = await ControllerBrokerWire.ReadAsync(pipe, cancel.Token).ConfigureAwait(false);
                byte[] response;
                using (var r = MvcSourceWire.Reader(request)) {
                    if (!live() || WindowsPeer.Client(pipe) != client || WindowsPeer.Ticks(client) != ticks) break;
                    byte op = r.ReadByte();
                    if (request.Length != (op == 2 ? 17 : op is 1 or 3 ? 33 : 0)) throw new InvalidDataException();
                    if (op == 1) {
                        var hash = r.ReadBytes(32); MvcSourceWire.End(r);
                        var proof = registration.VerifyHash(hash);
                        if (proof?.Current == true && proof.DocumentSocket != null) {
                            // Reuse the SAME private proof token on repeated hash reads.
                            var found = proofs.SingleOrDefault(p => p.Value.Proof.SameTicket(proof));
                            if (found.Key == Guid.Empty && proofs.Count >= capacity)
                                response = MvcSourceWire.Encode(w => { w.Write(false); w.Write("G8_MVC_CHANNEL_CAPACITY"); });
                            else {
                                Guid id = found.Key == Guid.Empty ? Guid.NewGuid() : found.Key;
                                if (found.Key == Guid.Empty) proofs.Add(id, (hash, proof));
                                response = MvcSourceWire.Encode(w => { w.Write(true); w.Write(id.ToByteArray()); });
                            }
                        } else response = MvcSourceWire.Encode(w => { w.Write(false); w.Write("G8_MVC_RESPONSE_UNAVAILABLE"); });
                    } else if (op is 2 or 3) {
                        var id = new Guid(r.ReadBytes(16)); long start = 0, length = 0;
                        if (op == 3) { start = r.ReadInt64(); length = r.ReadInt64(); }
                        MvcSourceWire.End(r);
                        bool current = proofs.TryGetValue(id, out var held) && held.Proof.Current &&
                            registration.VerifyHash(held.Hash) is { } unique && unique.SameTicket(held.Proof);
                        var peer = current ? held.Proof.DocumentSocket : null;
                        var mapped = current && op == 3 ? MvcSourceRegistration.Map(held.Proof, start, length) : null;
                        response = MvcSourceWire.Encode(w => {
                            bool accept = live() && current && held.Proof.Current && peer != null && (op != 3 || mapped != null);
                            w.Write(accept);
                            if (!accept) { w.Write(registration.Diagnostic); return; }
                            if (op == 2) { w.Write(peer!.ServerPid); w.Write(peer.ServerTicks); w.Write(peer.ClientPid); w.Write(peer.ClientTicks);
                                w.Write(peer.ServerAddress); w.Write(peer.ServerPort); w.Write(peer.ClientAddress); w.Write(peer.ClientPort); }
                            else MvcSourceWire.Mapping(w, mapped!);
                        });
                    } else throw new InvalidDataException();
                }
                if (!live() || WindowsPeer.Client(pipe) != client || WindowsPeer.Ticks(client) != ticks) break;
                await ControllerBrokerWire.WriteAsync(pipe, response, cancel.Token).ConfigureAwait(false);
            }
        } catch { /* EOF, invalid peer or protocol closes all retained handles. */ }
        finally {
            foreach (var p in proofs.Values) Array.Clear(p.Hash); proofs.Clear();
            try { if (pipe.IsConnected) pipe.Disconnect(); } catch { }
        }
        }
        pipe.Dispose();
    }
    public void Dispose() { cancel.Cancel(); pipe.Dispose(); }
}

internal sealed class MvcSourceClient : MvcSourceRegistration
{
    readonly NamedPipeClientStream pipe;
    readonly Func<bool> admitted;
    readonly int pid; readonly long ticks;
    readonly object sync = new();
    bool closed;
    internal override string Diagnostic => failure;
    string failure = "G8_MVC_CHANNEL_NOT_READY";
    internal string Failure => failure;
    internal MvcSourceClient(Guid session, Guid process, int pid, long ticks, Func<bool> admitted) {
        this.pid = pid; this.ticks = ticks; this.admitted = admitted;
        pipe = new(".", MvcSourceWire.Endpoint(session, process), PipeDirection.InOut, PipeOptions.Asynchronous);
    }
    bool PeerCurrent() => !closed && admitted() && pipe.IsConnected && WindowsPeer.Server(pipe) == pid && WindowsPeer.Ticks(pid) == ticks;
    byte[]? Read(Action<BinaryWriter> write) {
        lock (sync) try {
            // Availability bound only. Native/build liveness is re-read on
            // every operation and after I/O, including negative hash reads.
            using var timeout = new CancellationTokenSource(10000);
            if (closed || !admitted()) return null;
            if (!pipe.IsConnected) pipe.ConnectAsync(timeout.Token).GetAwaiter().GetResult();
            if (!PeerCurrent()) throw new InvalidDataException();
            var bytes = MvcSourceWire.Encode(write);
            var reply = Task.Run(async () => {
                await ControllerBrokerWire.WriteAsync(pipe, bytes, timeout.Token).ConfigureAwait(false);
                return await ControllerBrokerWire.ReadAsync(pipe, timeout.Token).ConfigureAwait(false);
            }).GetAwaiter().GetResult();
            if (!PeerCurrent()) throw new InvalidDataException();
            return reply;
        } catch (Exception error) { failure = "G8_MVC_AUTHENTICATED_CHANNEL_REVOKED_" + (error is OperationCanceledException ? "DEADLINE" : error is EndOfStreamException ? "EOF" : error is IOException ? "IO" : error.GetType().Name); Dispose(); return null; }
    }
    internal override Proof? VerifyResponse(ReadOnlySpan<byte> bytes) {
        var hash = SHA256.HashData(bytes);
        try {
            var reply = Read(w => { w.Write((byte)1); w.Write(hash); }); if (reply == null) return null;
            using var r = MvcSourceWire.Reader(reply);
            if (!r.ReadBoolean()) { failure = r.ReadString(); MvcSourceWire.End(r); return null; }
            var id = new Guid(r.ReadBytes(16)); MvcSourceWire.End(r); return id == Guid.Empty ? null : new RemoteProof(this, id);
        } catch { Dispose(); return null; } finally { Array.Clear(hash); }
    }
    sealed class RemoteProof : Proof
    {
        readonly MvcSourceClient owner;
        readonly Guid id;
        internal RemoteProof(MvcSourceClient owner, Guid id) { this.owner = owner; this.id = id; }
        internal override bool SameTicket(Proof other) => other is RemoteProof p && ReferenceEquals(owner, p.owner) && id == p.id;
        internal override bool Current => Transport != null;
        internal override Peer? Transport { get {
            var reply = owner.Read(w => { w.Write((byte)2); w.Write(id.ToByteArray()); }); if (reply == null) return null;
            try { using var r = MvcSourceWire.Reader(reply); if (!r.ReadBoolean()) { owner.failure = r.ReadString(); MvcSourceWire.End(r); return null; }
                var p = new Peer(r.ReadInt32(), r.ReadInt64(), r.ReadInt32(), r.ReadInt64(), r.ReadString(), r.ReadInt32(), r.ReadString(), r.ReadInt32()); MvcSourceWire.End(r);
                return p.ServerPid == owner.pid && p.ServerTicks == owner.ticks && p.ServerPort is > 0 and <= 65535 &&
                    p.ClientPort is > 0 and <= 65535 && System.Net.IPAddress.TryParse(p.ServerAddress, out var server) && System.Net.IPAddress.IsLoopback(server) &&
                    System.Net.IPAddress.TryParse(p.ClientAddress, out var client) && System.Net.IPAddress.IsLoopback(client) ? p : null;
            } catch { owner.Dispose(); return null; }
        } }
        internal override Mapping? MapOpening(long start, long length) {
            var reply = owner.Read(w => { w.Write((byte)3); w.Write(id.ToByteArray()); w.Write(start); w.Write(length); }); if (reply == null) return null;
            try { using var r = MvcSourceWire.Reader(reply); if (!r.ReadBoolean()) { owner.failure = r.ReadString(); MvcSourceWire.End(r); return null; }
                var m = MvcSourceWire.Mapping(r); MvcSourceWire.End(r); return Current ? m : null;
            } catch { owner.Dispose(); return null; }
        }
    }
    public override void Dispose() { lock (sync) { closed = true; pipe.Dispose(); } }
}
