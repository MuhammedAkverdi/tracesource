using System.Reflection;
using Trace.ReceivingRequestSpike;

namespace Trace.RuntimeWitness.ControllerComposition;

// Server-owned read subject, never an imported certificate. Correlation,
// completion, OS ownership, physical invocation and source belong to one
// receiving occurrence. Browser G1/root admission is a separate prerequisite.
internal sealed record ControllerBrokerSubject(ControllerDestinationSubject Destination,
    ulong Invocation, Guid Mvid, int MethodToken, ControllerSourceSubject Source, uint Outcome,
    string Controller, string Action, string HttpMethod)
{
    public string State => "OBSERVED";
    public override string ToString() => "ControllerBrokerSubject(host-only)";
}

internal sealed class ControllerBrokerBinding : IDisposable
{
    readonly object sync = new();
    readonly ReceivingRequestRuntime runtime;
    readonly ControllerApplicationAdmission application;
    readonly ControllerDestinationBinding destination;
    readonly ControllerReceivingBinding invocation;
    readonly Dictionary<Guid, ControllerBrokerReadHandle> handles = [];
    readonly Dictionary<(ulong, ulong, uint), Guid> occurrences = [];
    readonly int capacity;
    bool closed;
    internal int LastGate { get; private set; }

    internal ControllerBrokerBinding(ReceivingRequestRuntime runtime, ControllerApplicationAdmission application,
        IReadOnlyDictionary<uint, MethodInfo> targets, int capacity = 256)
    {
        if (capacity is < 1 or > 4096) throw new ArgumentOutOfRangeException(nameof(capacity));
        this.runtime = runtime; this.application = application; this.capacity = capacity;
        destination = new(runtime, application); invocation = new(runtime, application, targets);
    }

    internal ControllerBrokerReadHandle? Open(BrowserRequestIdentity identity)
    {
        lock (sync) {
            if (closed || !Scope(identity)) return null;
            if (handles.TryGetValue(identity.RequestInstance, out var existing)) {
                // A handle belongs to the complete immutable browser scope, not
                // just a traceparent or a request ID. Scope substitution retires
                // only this request; independently bound requests remain live.
                if (existing.Identity != identity) { existing.Revoke(); return null; }
                return existing.Read() == null ? null : existing;
            }
            if (handles.Count >= capacity) return null;
            var subject = Read(identity);
            if (subject == null) return null;
            var occurrence = (subject.Destination.Request, subject.Destination.Connection, subject.Destination.Ordinal);
            if (occurrences.TryGetValue(occurrence, out var previous)) {
                handles[previous].Revoke(); return null;
            }
            var handle = ControllerBrokerReadHandle.Create(this, identity, subject);
            if (handle == null) return null;
            handles.Add(identity.RequestInstance, handle);
            occurrences.Add(occurrence, identity.RequestInstance);
            return handle;
        }
    }

    bool Scope(BrowserRequestIdentity id) => id.Session == application.Session && id.ProcessInstance == application.ProcessInstance &&
        new[] { id.Session, id.ProcessInstance, id.RequestInstance, id.Interaction, id.Arm, id.BrowserTarget, id.Frame, id.Document }
            .All(v => v != Guid.Empty) && id.Generation >= 0 && id.Attempt == 1 && id.Hop == 0;

    ControllerBrokerSubject? Read(BrowserRequestIdentity id)
    {
        LastGate = 1;
        if (closed || !application.ParentBound || !application.Live || !Scope(id)) return null;
        LastGate = 2;
        var peer = destination.Read(id);
        if (peer == null) { LastGate = destination.LastGate; return null; }
        LastGate = 3;
        var method = invocation.Read(peer.Request);
        if (method == null || method.Request.Request != peer.Request || method.Request.Connection != peer.Connection ||
            method.Request.Ordinal != peer.Ordinal || method.Request.Outcome != 0 || method.Invocation.Outcome != 0) return null;
        // Reading source/native code can outlive the first OS/lifetime read.
        // Check both producers again, including exact invocation/source identity.
        LastGate = 4;
        var httpMethod=runtime.HttpMethodFor(peer.Request);
        var controller=method.Method.DeclaringType?.FullName;
        if(string.IsNullOrEmpty(controller)||string.IsNullOrEmpty(httpMethod))return null;
        if (destination.Read(id) != peer || invocation.Read(peer.Request) != method ||
            !application.ParentBound || !application.Live || !runtime.NativeMethodMatches(method.Invocation.Target, method.Method)||
            runtime.HttpMethodFor(peer.Request)!=httpMethod) return null;
        LastGate = 0;
        return new(peer, method.Invocation.Invocation, method.Method.Module.ModuleVersionId,
            method.Method.MetadataToken, method.Source, method.Invocation.Outcome,controller,method.Method.Name,httpMethod);
    }

    public void Dispose() { lock (sync) { closed = true; foreach (var handle in handles.Values) handle.Revoke(); } }

    // Only the actual binding can mint these. No wire/JSON/fixture constructor,
    // no authority bit and no ability to retarget a retained read handle.
    internal sealed class ControllerBrokerReadHandle
    {
        readonly ControllerBrokerBinding owner;
        readonly ControllerBrokerSubject original;
        bool revoked;
        internal BrowserRequestIdentity Identity { get; }
        private ControllerBrokerReadHandle(ControllerBrokerBinding owner, BrowserRequestIdentity identity, ControllerBrokerSubject original)
        { this.owner = owner; Identity = identity; this.original = original; }
        internal static ControllerBrokerReadHandle? Create(ControllerBrokerBinding owner, BrowserRequestIdentity identity, ControllerBrokerSubject expected)
        {
            // A caller can supply a selector, never the subject or authority.
            // Creation repeats the owner's actual native/application read.
            var subject = owner.Read(identity);
            return subject == null || subject != expected ? null : new(owner, identity, subject);
        }
        internal ControllerBrokerSubject? Read()
        {
            lock (owner.sync) {
                if (revoked || !owner.handles.TryGetValue(Identity.RequestInstance, out var registered) ||
                    !ReferenceEquals(registered, this)) return null;
                var current = owner.Read(Identity);
                if (current != original) { revoked = true; return null; }
                return current;
            }
        }
        internal void Revoke() { lock (owner.sync) revoked = true; }
        public override string ToString() => "ControllerBrokerReadHandle(host-only)";
    }
}
