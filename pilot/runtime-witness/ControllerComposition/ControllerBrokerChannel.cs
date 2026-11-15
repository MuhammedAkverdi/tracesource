using System.IO.Pipes;
using System.Text.Json;
using Trace.RuntimeWitness;
namespace Trace.RuntimeWitness.ControllerComposition;
internal sealed class ControllerBrokerChannel : IDisposable
{
    readonly NamedPipeServerStream pipe;
    readonly CancellationTokenSource cancel = new();
    readonly Func<BrowserRequestIdentity, ControllerBrokerBinding.ControllerBrokerReadHandle?> open;
    readonly Task serving;
    readonly Guid session, process;
    readonly Func<int> rejectionGate;
    internal ControllerBrokerChannel(Guid session, Guid process,
        Func<BrowserRequestIdentity, ControllerBrokerBinding.ControllerBrokerReadHandle?> open, Func<int> rejectionGate)
    {
        this.session = session; this.process = process; this.open = open; this.rejectionGate = rejectionGate;
        pipe = WindowsPeer.Create(ControllerBrokerWire.Endpoint(session, process));
        serving = ServeAsync();
    }
    async Task ServeAsync()
    {
        try {
            await pipe.WaitForConnectionAsync(cancel.Token);
            int client = WindowsPeer.Client(pipe); long ticks = WindowsPeer.Ticks(client);
            while (!cancel.IsCancellationRequested) {
                var bytes = await ControllerBrokerWire.ReadAsync(pipe, cancel.Token);
                var identity = JsonSerializer.Deserialize<BrowserRequestIdentity>(bytes);
                ControllerBrokerObservation? observation = null;
                if (identity != null && identity.Session == session && identity.ProcessInstance == process &&
                    WindowsPeer.Client(pipe) == client && WindowsPeer.Ticks(client) == ticks) {
                    var handle = open(identity); var subject = handle?.Read();
                    if (subject != null && handle!.Read() == subject) {
                        var peer = subject.Destination.Peer; var source = subject.Source;
                        observation = new(subject.Destination.Request, subject.Destination.Connection, subject.Destination.Ordinal,
                            subject.Invocation, subject.Mvid, subject.MethodToken, source.Document, source.Hash, source.Start, source.Length,
                            peer.ServerPid, peer.ServerTicks, peer.ClientPid, peer.ClientTicks,subject.Controller,subject.Action,subject.HttpMethod);
                    }
                }
                await ControllerBrokerWire.WriteAsync(pipe, JsonSerializer.SerializeToUtf8Bytes(new ControllerBrokerReply(observation, observation == null ? rejectionGate() : 0)), cancel.Token);
            }
        } catch { /* No protocol bytes or environment details are logged. EOF revokes the connection. */ }
        finally { pipe.Dispose(); }
    }
    internal Task Completion => serving;
    public void Dispose() { cancel.Cancel(); pipe.Dispose(); }
}
