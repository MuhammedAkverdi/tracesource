using System.Security.Cryptography;
using Trace.RuntimeWitness;
using System.IO.Pipes;
using System.Text.Json;
using Trace.RuntimeWitness.ControllerComposition;

namespace Trace.Browser.Trace;

// Authenticated Receiver registration is a selector. Native process ancestry,
// mapped pinned images and retained file handles are re-read independently.
internal sealed record RuntimeWitnessBrowserLaunch(Guid Session, Guid Process, int Pid, string Ticks,
    int ReceiverPid, string ReceiverTicks, string ReceiverPath, string ReceiverHash,
    int HostPid, string HostTicks, string S2Path, string S2Hash, string BootstrapPath, string BootstrapHash);
internal sealed class RuntimeWitnessProductIngress : IDisposable
{
    readonly List<FileStream> pins = [];
    internal RuntimeWitnessBrowserLaunch Launch { get; }
    bool closed;
    internal string Failure { get; private set; } = "UNVERIFIED_RW_S2_PRODUCT_INGRESS";
    NamedPipeClientStream? channel;
    readonly SemaphoreSlim readGate = new(1);
    private RuntimeWitnessProductIngress(RuntimeWitnessBrowserLaunch launch)
    {
        Launch = launch;
        try { Pin(launch.ReceiverPath, launch.ReceiverHash); Pin(launch.S2Path, launch.S2Hash);
            Pin(launch.BootstrapPath, launch.BootstrapHash);
            Pin(Path.Combine(Path.GetDirectoryName(launch.BootstrapPath)!, "TraceRuntimeWitnessS2Hook.dll"), launch.S2Hash);
            if (!Read()) throw new InvalidDataException();
        } catch { Dispose(); throw new InvalidOperationException(Failure); }
    }
    internal static RuntimeWitnessProductIngress Open(RuntimeWitnessBrowserLaunch launch) => new(launch);
    internal async Task<ControllerBrokerObservation?> ReadControllerAsync(BrowserRequestIdentity identity)
    {
        await readGate.WaitAsync();
        try {
            if (!Read() || identity.Session != Launch.Session || identity.ProcessInstance != Launch.Process) return null;
            // Native/source closure is re-read for the same retained handle.
            // A bounded I/O deadline is availability only, never evidence.
            using var deadline = new CancellationTokenSource(20000);
            if (channel == null) {
                Failure = "UNVERIFIED_RW_S2_PRODUCT_BROKER_CONNECT";
                channel = new NamedPipeClientStream(".", ControllerBrokerWire.Endpoint(Launch.Session, Launch.Process), PipeDirection.InOut, PipeOptions.Asynchronous);
                await channel.ConnectAsync(deadline.Token);
            }
            bool Peer() => Read() && channel.IsConnected && WindowsPeer.Server(channel) == Launch.Pid &&
                WindowsPeer.Ticks(Launch.Pid).ToString(System.Globalization.CultureInfo.InvariantCulture) == Launch.Ticks;
            Failure = "UNVERIFIED_RW_S2_PRODUCT_BROKER_PEER";
            if (!Peer()) { Dispose(); return null; }
            Failure = "UNVERIFIED_RW_S2_PRODUCT_BROKER_WRITE";
            await ControllerBrokerWire.WriteAsync(channel, JsonSerializer.SerializeToUtf8Bytes(identity), deadline.Token);
            Failure = "UNVERIFIED_RW_S2_PRODUCT_BROKER_READ";
            var reply = JsonSerializer.Deserialize<ControllerBrokerReply>(await ControllerBrokerWire.ReadAsync(channel, deadline.Token));
            var subject = reply?.Subject;
            Failure = "UNVERIFIED_RW_S2_PRODUCT_BROKER_FINAL_PEER";
            if (!Peer()) { Dispose(); return null; }
            if (subject != null && (subject.ServerPid != Launch.Pid ||
                subject.ServerTicks.ToString(System.Globalization.CultureInfo.InvariantCulture) != Launch.Ticks||
                string.IsNullOrWhiteSpace(subject.Controller)||string.IsNullOrWhiteSpace(subject.Action)||
                string.IsNullOrWhiteSpace(subject.HttpMethod))) { Dispose(); return null; }
            Failure = subject == null ? "UNVERIFIED_RW_S2_PRODUCT_SERVER_" + (reply?.Gate switch {
                1 => "APPLICATION_SCOPE", 2 => "DESTINATION", 3 => "INVOCATION", 4 => "FINAL_READ",
                11 => "DESTINATION_SCOPE", 12 => "NATIVE_CORRELATION_COMPLETION", 13 => "NATIVE_OS_PEER", 14 => "DESTINATION_FINAL_READ",
                21 => "PEER_AUTHORITY", 22 => "PEER_REQUEST", 23 => "PEER_COMPLETION", 24 => "PEER_SEAL_MISSING_OR_CHANGED",
                25 => "PEER_CORRELATION_REPLAY", 26 => "PEER_PROCESS_CHANGED", 27 => "PEER_TCP_TABLE", 28 => "PEER_FINAL_READ", _ => "SUBJECT"
            }) : "RW_S2_PRODUCT_BROKER_OBSERVED";
            return subject;
        } catch (Exception error) {
            Failure += error switch {
                OperationCanceledException => "_DEADLINE", EndOfStreamException => "_EOF",
                JsonException => "_SCHEMA", IOException => "_IO", _ => "_INVALID"
            };
            Dispose(); return null;
        }
        finally { readGate.Release(); }
    }
    internal bool Read()
    {
        try {
            if (closed) return false;
            if (Launch.Session == Guid.Empty || Launch.Process == Guid.Empty) return Reject("SCOPE");
            if (WindowsPeer.Ticks(Launch.Pid).ToString(System.Globalization.CultureInfo.InvariantCulture) != Launch.Ticks ||
                WindowsPeer.Ticks(Launch.ReceiverPid).ToString(System.Globalization.CultureInfo.InvariantCulture) != Launch.ReceiverTicks ||
                WindowsPeer.Ticks(Launch.HostPid).ToString(System.Globalization.CultureInfo.InvariantCulture) != Launch.HostTicks) return Reject("PROCESS_START");
            if (WindowsPeer.Parent(Launch.Pid) != Launch.ReceiverPid || WindowsPeer.Parent(Launch.ReceiverPid) != Launch.HostPid) return Reject("PROCESS_PARENT");
            if (!WindowsPeer.Mapped(Launch.ReceiverPid, Launch.ReceiverPath)) return Reject("RECEIVER_MAP");
            if (!WindowsPeer.Mapped(Launch.Pid, Launch.BootstrapPath)) return Reject("BOOTSTRAP_MAP");
            if (!WindowsPeer.Mapped(Launch.Pid, Launch.S2Path) && !WindowsPeer.Mapped(Launch.Pid,
                Path.Combine(Path.GetDirectoryName(Launch.BootstrapPath)!, "TraceRuntimeWitnessS2Hook.dll"))) return Reject("S2_MAP");
            return true;
        } catch { return Reject("PROCESS_READ"); }
    }
    bool Reject(string suffix) { Failure = "UNVERIFIED_RW_S2_PRODUCT_INGRESS_" + suffix; return false; }
    void Pin(string path, string hash)
    {
        if (!Path.IsPathFullyQualified(path) || path.StartsWith("\\\\", StringComparison.Ordinal) ||
            hash.Length != 64 || !hash.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f')) throw new InvalidDataException();
        for (string? item = Path.GetFullPath(path); item != null; item = Path.GetDirectoryName(item))
            if ((File.GetAttributes(item) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
        var pin = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); pins.Add(pin);
        if (Convert.ToHexString(SHA256.HashData(pin)).ToLowerInvariant() != hash) throw new InvalidDataException();
    }
    public void Dispose() { closed = true; channel?.Dispose(); foreach (var pin in pins) pin.Dispose(); pins.Clear(); }
}
