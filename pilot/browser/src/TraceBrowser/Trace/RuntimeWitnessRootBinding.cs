using System.Security.Cryptography;

namespace Trace.Browser.Trace;

// These are host observations, never page messages or deserialized receipts.
// This ledger does not collect them and cannot certify their origin. In particular,
// BOUND is a transport ticket state, NOT a CONFIRMED controller/source claim.
internal sealed record RuntimeWitnessRequestScope(Guid Session, Guid Interaction, Guid Arm,
    Guid BrowserTarget, Guid Frame, Guid Document, long Generation, Guid RequestInstance,
    int Attempt, int Hop, Guid WebProcessInstance);

internal sealed record RuntimeWitnessRootFacts(RuntimeWitnessRequestScope Scope,
    int Tree, int Event, int Occurrence, bool AckValid, bool RootBound, bool RootTrusted,
    bool RawTargetExact, bool Sealed);

internal enum RuntimeWitnessRequestProfile { Unsupported, DirectFetch, NativeAnchor, NativeForm, HandlerNavigation }
internal sealed record RuntimeWitnessPauseFacts(RuntimeWitnessRequestScope Scope,
    RuntimeWitnessRequestProfile Profile, bool IndependentNetworkInstanceBinding,
    bool CausalOperationBinding, bool ProfileCapability, bool DestinationProcessPinned);

internal sealed record RuntimeWitnessReceiverFacts(Guid Session, Guid ProcessInstance,
    string IncomingTrace, string IncomingParent, string ServerSpan, long ServerRequest,
    long Sequence, bool ProcessPinned);

internal sealed record RuntimeWitnessTicketResult(string State, string Code)
{
    internal bool Ready => State is "PROVISIONAL" or "MATCHED" or "BOUND";
}

internal sealed class RuntimeWitnessTicket
{
    internal RuntimeWitnessTicket(RuntimeWitnessRequestScope scope)
    {
        Scope = scope;
        TraceId = FreshHex(16);
        ClientSpanId = FreshHex(8);
    }
    internal RuntimeWitnessTicket(RuntimeWitnessRequestScope scope, RuntimeWitnessTransportHandle transport)
    {
        Scope = scope; TraceId = transport.TraceId; ClientSpanId = transport.ClientSpanId;
    }
    internal RuntimeWitnessRequestScope Scope { get; }
    internal string TraceId { get; }
    internal string ClientSpanId { get; }
    // Use only at the actual per-request pause. Never serialize the ticket or header.
    internal string TraceParentForTransport => $"00-{TraceId}-{ClientSpanId}-01";
    public override string ToString() => "RuntimeWitnessTicket(host-only)";
    private static string FreshHex(int bytes)
    {
        string value;
        do { value = Convert.ToHexString(RandomNumberGenerator.GetBytes(bytes)).ToLowerInvariant(); }
        while (value.All(c => c == '0'));
        return value;
    }
}

/// <summary>
/// S2 provisional transport ledger. No network interception or claim promotion is
/// performed here. Callers must obtain the facts from independently certified host
/// collectors; S1 ACTION/PAGE events are insufficient. Terminal entries are retained
/// until Close, including expired entries, so capacity cannot resurrect a replay.
/// </summary>
internal sealed class RuntimeWitnessRootBinding
{
    private sealed class Entry(RuntimeWitnessTicket ticket, RuntimeWitnessRootFacts root, long started)
    {
        internal readonly RuntimeWitnessTicket Ticket = ticket;
        internal readonly RuntimeWitnessRootFacts Root = root;
        internal readonly long Started = started;
        internal string State = "PROVISIONAL";
        internal string Code = "RW_S2_TICKET_PROVISIONAL";
        internal RuntimeWitnessReceiverFacts? Receiver;
        internal RuntimeWitnessRequestTransport? Transport;
        internal RuntimeWitnessTransportHandle? TransportHandle;
    }

    private readonly object _gate = new();
    private readonly Guid _session;
    private readonly int _capacity;
    private readonly long _leaseMs;
    private readonly Func<long> _monotonicMs;
    private readonly Dictionary<RuntimeWitnessRequestScope, Entry> _entries = [];
    private readonly Dictionary<(Guid Process, long Request), Entry> _receivers = [];
    private readonly Dictionary<(Guid Process, string Span), Entry> _serverSpans = [];
    private readonly Dictionary<Guid, long> _fences = [];
    private readonly Dictionary<RuntimeWitnessTransportHandle, Entry> _transports = [];
    private bool _closed;

    internal RuntimeWitnessRootBinding(Guid session, int capacity = 256, long leaseMs = 10000,
        Func<long>? monotonicMs = null)
    {
        if (session == Guid.Empty || capacity is < 1 or > 4096 || leaseMs is < 1 or > 60000)
            throw new ArgumentOutOfRangeException(nameof(capacity));
        _session = session;
        _capacity = capacity;
        _leaseMs = leaseMs;
        monotonicMs ??= () => Environment.TickCount64;
        _monotonicMs = monotonicMs;
    }

    internal RuntimeWitnessTicketResult Reserve(RuntimeWitnessRootFacts root, RuntimeWitnessPauseFacts pause,
        out RuntimeWitnessTicket? ticket)
        => ReserveCore(root, pause, null, null, out ticket);

    // Adopt the identity actually injected at this native pause. Reserve() is
    // retained for the original isolated ledger tests, but cannot supply the
    // browser bridge identity. Neither route certifies the input host facts.
    internal RuntimeWitnessTicketResult ReserveTransport(RuntimeWitnessRootFacts root, RuntimeWitnessPauseFacts pause,
        RuntimeWitnessRequestTransport transport, RuntimeWitnessTransportHandle handle, out RuntimeWitnessTicket? ticket)
    {
        ticket = null;
        if (transport is null || handle is null) return Failure("TRANSPORT_HANDLE_MISMATCH");
        return ReserveCore(root, pause, transport, handle, out ticket);
    }

    private RuntimeWitnessTicketResult ReserveCore(RuntimeWitnessRootFacts root, RuntimeWitnessPauseFacts pause,
        RuntimeWitnessRequestTransport? transport, RuntimeWitnessTransportHandle? handle, out RuntimeWitnessTicket? ticket)
    {
        lock (_gate)
        {
            ticket = null;
            if (_closed) return Failure("PROCESS_EPOCH", true);
            if (!ValidScope(root.Scope) || root.Scope != pause.Scope) return Failure("REQUEST_SCOPE_MISMATCH");
            if (transport is not null && handle is not null)
            {
                var capture = transport.Status(handle);
                var context = handle.Context;
                if (capture.State is not ("PROVISIONAL" or "BROWSER_CAPTURE_COMPLETE") || context != transport.Context ||
                    context.Session != root.Scope.Session || context.BrowserTarget != root.Scope.BrowserTarget ||
                    context.FrameInstance != root.Scope.Frame ||
                    context.Document != root.Scope.Document || context.Generation != root.Scope.Generation ||
                    context.WebProcessCandidate != root.Scope.WebProcessInstance || handle.RequestInstance != root.Scope.RequestInstance)
                    return Failure("TRANSPORT_HANDLE_MISMATCH");
                if (_transports.TryGetValue(handle, out var reused)) return Revoke(reused, "TICKET_REPLAY");
                if (!transport.IsAwaitingContinuation(handle)) return Failure("TRANSPORT_RESERVATION_LATE");
            }
            if (!root.AckValid || !root.RootBound || !root.RawTargetExact || root.Tree <= 0 || root.Event <= 0 || root.Occurrence <= 0)
                return Failure("ROOT_BINDING_MISSING");
            if (!root.RootTrusted) return Failure("ROOT_UNTRUSTED");
            if (!pause.DestinationProcessPinned) return Failure("DESTINATION_UNPINNED", true);
            if (pause.Profile == RuntimeWitnessRequestProfile.Unsupported || !pause.ProfileCapability)
                return Failure("REQUEST_PROFILE_UNSUPPORTED");
            if (!pause.IndependentNetworkInstanceBinding) return Failure("PAUSE_NETWORK_BINDING_MISSING");
            if (!pause.CausalOperationBinding) return Failure(pause.Profile is RuntimeWitnessRequestProfile.NativeAnchor or RuntimeWitnessRequestProfile.NativeForm
                ? "NATIVE_ACTION_BINDING_MISSING" : "HANDLER_REQUEST_BINDING_MISSING");
            if (_entries.TryGetValue(root.Scope, out var previous)) return Revoke(previous, "TICKET_REPLAY");
            if (_entries.Count >= _capacity) return Failure("LEDGER_CAPACITY");
            ticket = handle is null ? new RuntimeWitnessTicket(root.Scope) : new RuntimeWitnessTicket(root.Scope, handle);
            var entry = new Entry(ticket, root, _monotonicMs()) { Transport = transport, TransportHandle = handle };
            _entries.Add(root.Scope, entry);
            if (handle is not null) _transports.Add(handle, entry);
            return new("PROVISIONAL", "RW_S2_TICKET_PROVISIONAL");
        }
    }

    internal RuntimeWitnessTicketResult MatchReceiver(RuntimeWitnessTicket ticket, RuntimeWitnessReceiverFacts receiver)
    {
        lock (_gate)
        {
            var found = Find(ticket, out var entry);
            if (!found.Ready) return found;
            if (entry!.State != "PROVISIONAL") return Revoke(entry, "TICKET_REPLAY");
            if (!receiver.ProcessPinned || receiver.Session != _session || receiver.ProcessInstance != ticket.Scope.WebProcessInstance)
                return Revoke(entry, "PROCESS_MISMATCH");
            if (!NonzeroHex(receiver.IncomingTrace, 32) || !NonzeroHex(receiver.IncomingParent, 16) ||
                !NonzeroHex(receiver.ServerSpan, 16) || receiver.ServerSpan == receiver.IncomingParent ||
                receiver.ServerRequest <= 0 || receiver.Sequence <= 0)
                return Revoke(entry, "RECEIVER_IDENTITY_INVALID");
            // Host ticket identity is unrelated to server-local requestId.
            if (receiver.IncomingTrace != ticket.TraceId || receiver.IncomingParent != ticket.ClientSpanId)
                return Reject(entry, "TRANSPORT_IDENTITY_MISMATCH");
            if (_receivers.TryGetValue((receiver.ProcessInstance, receiver.ServerRequest), out var reused) ||
                _serverSpans.TryGetValue((receiver.ProcessInstance, receiver.ServerSpan), out reused))
            {
                Revoke(reused, "TICKET_REPLAY");
                return Revoke(entry, "TICKET_REPLAY");
            }
            if (_fences.TryGetValue(receiver.ProcessInstance, out var fence) && receiver.Sequence <= fence)
                return Revoke(entry, "RECEIVER_SEQUENCE_REPLAY");
            _fences[receiver.ProcessInstance] = receiver.Sequence;
            _receivers.Add((receiver.ProcessInstance, receiver.ServerRequest), entry);
            _serverSpans.Add((receiver.ProcessInstance, receiver.ServerSpan), entry);
            entry.Receiver = receiver;
            entry.State = "MATCHED";
            entry.Code = "RW_S2_TICKET_MATCHED";
            return new(entry.State, entry.Code);
        }
    }

    internal RuntimeWitnessTicketResult Commit(RuntimeWitnessTicket ticket, RuntimeWitnessRootFacts finalRoot,
        bool browserSendComplete, bool browserResponseComplete, bool browserRequestComplete, long receiverFence)
    {
        lock (_gate)
        {
            var found = Find(ticket, out var entry);
            if (!found.Ready) return found;
            if (entry!.State == "BOUND") return Revoke(entry, "TICKET_REPLAY");
            if (!finalRoot.Sealed) return Reject(entry, "SEAL_MISSING");
            if (entry.Root with { Sealed = finalRoot.Sealed } != finalRoot)
                return Revoke(entry, "FINAL_ROOT_MISMATCH");
            if (entry.Receiver is null || !browserSendComplete || !browserResponseComplete || !browserRequestComplete ||
                entry.Transport is not null && !entry.Transport.BrowserLifetimeComplete(entry.TransportHandle) ||
                receiverFence < entry.Receiver.Sequence || receiverFence <= 0)
                return Reject(entry, "LIFETIME_INCOMPLETE");
            entry.State = "BOUND";
            entry.Code = "RW_S2_TICKET_BOUND";
            return new(entry.State, entry.Code);
        }
    }

    // Re-read before using a ticket: late replay revokes a previously bound ticket.
    internal RuntimeWitnessTicketResult Status(RuntimeWitnessTicket ticket)
    {
        lock (_gate) return Find(ticket, out _);
    }

    internal void Close()
    {
        lock (_gate)
        {
            _closed = true;
            _entries.Clear(); _receivers.Clear(); _serverSpans.Clear(); _fences.Clear(); _transports.Clear();
        }
    }

    private RuntimeWitnessTicketResult Find(RuntimeWitnessTicket ticket, out Entry? entry)
    {
        entry = null;
        if (_closed) return Failure("PROCESS_EPOCH", true);
        if (!_entries.TryGetValue(ticket.Scope, out entry) || !ReferenceEquals(entry.Ticket, ticket))
            return Failure("TICKET_UNKNOWN", true);
        if (entry.State is "UNVERIFIED" or "TRACE_STOPPED") return new(entry.State, entry.Code);
        if (entry.Transport is { } transport)
        {
            var capture = transport.Status(entry.TransportHandle);
            if (capture.State == "TRACE_STOPPED") return Revoke(entry, "TRANSPORT_REPLAY");
            if (capture.State is not ("PROVISIONAL" or "BROWSER_CAPTURE_COMPLETE")) return Reject(entry, "TRANSPORT_UNAVAILABLE");
        }
        // Completed bindings remain valid until epoch closure/revocation. Lease only
        // limits an unfinished transaction, never evicts its replay tombstone.
        var now = _monotonicMs();
        if (now < entry.Started) return Revoke(entry, "CLOCK_REGRESSION");
        if (entry.State != "BOUND" && now - entry.Started >= _leaseMs) return Reject(entry, "TICKET_EXPIRED");
        return new(entry.State, entry.Code);
    }

    private bool ValidScope(RuntimeWitnessRequestScope scope) => scope.Session == _session &&
        new[] { scope.Session, scope.Interaction, scope.Arm, scope.BrowserTarget, scope.Frame, scope.Document,
            scope.RequestInstance, scope.WebProcessInstance }.All(v => v != Guid.Empty) &&
        scope.Generation >= 0 && scope.Attempt > 0 && scope.Hop >= 0;
    private static bool NonzeroHex(string value, int length) => value is not null && value.Length == length &&
        value.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f') && value.Any(c => c != '0');
    private static RuntimeWitnessTicketResult Failure(string suffix, bool stopped = false) =>
        new(stopped ? "TRACE_STOPPED" : "UNVERIFIED", $"{(stopped ? "TRACE_STOPPED" : "UNVERIFIED")}_RW_S2_{suffix}");
    private static RuntimeWitnessTicketResult Reject(Entry entry, string suffix)
    { var result = Failure(suffix); entry.State = result.State; entry.Code = result.Code; return result; }
    private static RuntimeWitnessTicketResult Revoke(Entry entry, string suffix)
    { var result = Failure(suffix, true); entry.State = result.State; entry.Code = result.Code; return result; }
}
