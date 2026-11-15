using Trace.ReceivingRequestSpike;

namespace Trace.RuntimeWitness.ControllerComposition;

// Host-local, revocable S1/application -> actual parser request -> OS TCP peer.
// This is a prerequisite, not a product capability or a wire certificate.
internal sealed record ControllerDestinationSubject(Guid Session,Guid ProcessInstance,ulong Request,ulong Connection,
    uint Ordinal,TcpProcessPeer Peer);
internal sealed class ControllerDestinationBinding(ReceivingRequestRuntime runtime,ControllerApplicationAdmission application)
{
    internal int LastGate { get; private set; }
    internal ControllerDestinationSubject? Read(BrowserRequestIdentity id)
    {
        LastGate=11;
        if(!application.ParentBound||!application.Live||id.Session!=application.Session||id.ProcessInstance!=application.ProcessInstance)return null;
        LastGate=12;
        var subjects=runtime.Subjects(id.Trace,id.Parent);
        if(subjects.Length!=1||subjects[0].Replayed||subjects[0].Request.State!=ReceiveState.Completed||subjects[0].Request.Outcome!=0)return null;
        var request=subjects[0].Request;
        LastGate=13;
        var peer=runtime.TransportPeer(request.Request);
        if(peer==null) { LastGate=runtime.LastPeerGate;return null; }
        if(peer.Value.ServerPid!=Environment.ProcessId)return null;
        LastGate=14;
        if(peer==null||peer.Value.ServerPid!=Environment.ProcessId||!application.Live||!application.ParentBound||
            id.Session!=application.Session||id.ProcessInstance!=application.ProcessInstance||
            !runtime.Subjects(id.Trace,id.Parent).SequenceEqual(subjects)||runtime.TransportPeer(request.Request)!=peer)return null;
        LastGate=0;
        return new(id.Session,id.ProcessInstance,request.Request,request.Connection,request.Ordinal,peer.Value);
    }
}
