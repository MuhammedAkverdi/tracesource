using Trace.Browser.Trace;

// Actual production ledger under test, with synthetic host-boundary observations.
// This is not evidence that a browser/default action or CLR method was observed.
var passed = 0;
void Check(string name, Action body)
{
    try { body(); passed++; }
    catch { Console.WriteLine($"FAIL={name}"); throw; }
}
void Equal(object? expected, object? actual) { if (!Equals(expected, actual)) throw new Exception("ASSERTION_FAILED"); }
RuntimeWitnessRequestScope Scope(Guid session) => new(session, Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
    Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(), 1, 0, Guid.NewGuid());
RuntimeWitnessRootFacts Root(RuntimeWitnessRequestScope scope) => new(scope, 1, 1, 1, true, true, true, true, false);
RuntimeWitnessPauseFacts Pause(RuntimeWitnessRequestScope scope) => new(scope, RuntimeWitnessRequestProfile.DirectFetch, true, true, true, true);
RuntimeWitnessReceiverFacts Receiver(RuntimeWitnessTicket ticket, long sequence = 1, long request = 1) =>
    new(ticket.Scope.Session, ticket.Scope.WebProcessInstance, ticket.TraceId, ticket.ClientSpanId,
        sequence.ToString("x16"), request, sequence, true);
(RuntimeWitnessRootBinding Ledger, RuntimeWitnessRootFacts Root, RuntimeWitnessTicket Ticket) Begin(int capacity = 256, Func<long>? clock = null)
{
    var session = Guid.NewGuid(); var ledger = new RuntimeWitnessRootBinding(session, capacity, monotonicMs: clock);
    var root = Root(Scope(session));
    Equal("PROVISIONAL", ledger.Reserve(root, Pause(root.Scope), out var ticket).State);
    return (ledger, root, ticket!);
}
void Bind((RuntimeWitnessRootBinding Ledger, RuntimeWitnessRootFacts Root, RuntimeWitnessTicket Ticket) test)
{
    Equal("MATCHED", test.Ledger.MatchReceiver(test.Ticket, Receiver(test.Ticket)).State);
    Equal("BOUND", test.Ledger.Commit(test.Ticket, test.Root with { Sealed = true }, true, true, true, 1).State);
}

Check("provisional_before_seal_and_receiver", () => {
    var t = Begin(); Equal("PROVISIONAL", t.Ledger.Status(t.Ticket).State);
    Equal(55, t.Ticket.TraceParentForTransport.Length); Equal("RuntimeWitnessTicket(host-only)", t.Ticket.ToString());
    Bind(t); Equal("BOUND", t.Ledger.Status(t.Ticket).State);
});
Check("fresh_identity_per_attempt", () => {
    var t = Begin(); var next = t.Root with { Scope = t.Root.Scope with { Attempt = 2 } };
    Equal("PROVISIONAL", t.Ledger.Reserve(next, Pause(next.Scope), out var ticket).State);
    Equal(false, t.Ticket.TraceId == ticket!.TraceId); Equal(false, t.Ticket.ClientSpanId == ticket.ClientSpanId);
});
Check("server_request_id_is_not_browser_id", () => { var t = Begin();
    Equal("MATCHED", t.Ledger.MatchReceiver(t.Ticket, Receiver(t.Ticket, request: 937)).State);
    Equal("BOUND", t.Ledger.Commit(t.Ticket, t.Root with { Sealed = true }, true, true, true, 1).State);
});
Check("duplicate_reserve_revokes_only_original", () => { var t = Begin(); Bind(t);
    Equal("TRACE_STOPPED_RW_S2_TICKET_REPLAY", t.Ledger.Reserve(t.Root, Pause(t.Root.Scope), out _).Code);
    Equal("TRACE_STOPPED", t.Ledger.Status(t.Ticket).State);
});
Check("late_receiver_replay_revokes_bound", () => { var t = Begin(); Bind(t);
    Equal("TRACE_STOPPED", t.Ledger.MatchReceiver(t.Ticket, Receiver(t.Ticket, 2)).State);
    Equal("TRACE_STOPPED", t.Ledger.Status(t.Ticket).State);
});
Check("duplicate_commit_revokes_bound", () => { var t = Begin(); Bind(t);
    Equal("TRACE_STOPPED", t.Ledger.Commit(t.Ticket, t.Root with { Sealed = true }, true, true, true, 1).State);
});
Check("unknown_ticket_does_not_revoke_independent", () => { var t = Begin(); Bind(t);
    Equal("TRACE_STOPPED_RW_S2_TICKET_UNKNOWN", t.Ledger.Status(new(t.Root.Scope)).Code);
    Equal("BOUND", t.Ledger.Status(t.Ticket).State);
});
Check("expired_tombstone_is_not_evicted", () => { long now = 0; var t = Begin(1, () => now); now = 10000;
    Equal("UNVERIFIED_RW_S2_TICKET_EXPIRED", t.Ledger.Status(t.Ticket).Code);
    var root = Root(Scope(t.Root.Scope.Session));
    Equal("UNVERIFIED_RW_S2_LEDGER_CAPACITY", t.Ledger.Reserve(root, Pause(root.Scope), out _).Code);
});
Check("completed_binding_does_not_expire", () => { long now = 0; var t = Begin(1, () => now); Bind(t); now = 60000;
    Equal("BOUND", t.Ledger.Status(t.Ticket).State);
});
Check("close_is_terminal", () => { var t = Begin(); Bind(t); t.Ledger.Close();
    Equal("TRACE_STOPPED_RW_S2_PROCESS_EPOCH", t.Ledger.Status(t.Ticket).Code);
    Equal("TRACE_STOPPED", t.Ledger.Reserve(t.Root, Pause(t.Root.Scope), out _).State);
});
Check("clock_regression", () => { long now = 10; var t = Begin(clock: () => now); now = 9;
    Equal("TRACE_STOPPED_RW_S2_CLOCK_REGRESSION", t.Ledger.Status(t.Ticket).Code);
});

var scopeMutations = new (string, Func<RuntimeWitnessRequestScope, RuntimeWitnessRequestScope>)[] {
    ("session", s => s with { Session = Guid.NewGuid() }), ("interaction", s => s with { Interaction = Guid.NewGuid() }),
    ("arm", s => s with { Arm = Guid.NewGuid() }), ("tab", s => s with { BrowserTarget = Guid.NewGuid() }),
    ("frame", s => s with { Frame = Guid.NewGuid() }), ("document", s => s with { Document = Guid.NewGuid() }),
    ("generation", s => s with { Generation = 2 }), ("request", s => s with { RequestInstance = Guid.NewGuid() }),
    ("attempt", s => s with { Attempt = 2 }), ("hop", s => s with { Hop = 1 }), ("process", s => s with { WebProcessInstance = Guid.NewGuid() })
};
foreach (var (name, mutate) in scopeMutations) Check("final_scope_" + name, () => {
    var t = Begin(); Equal("MATCHED", t.Ledger.MatchReceiver(t.Ticket, Receiver(t.Ticket)).State);
    Equal("TRACE_STOPPED_RW_S2_FINAL_ROOT_MISMATCH", t.Ledger.Commit(t.Ticket, t.Root with { Scope = mutate(t.Root.Scope), Sealed = true }, true, true, true, 1).Code);
});
foreach (var (name, mutate) in new (string, Func<RuntimeWitnessPauseFacts, RuntimeWitnessPauseFacts>)[] {
    ("no_independent_pause", p => p with { IndependentNetworkInstanceBinding = false }),
    ("no_causal_operation", p => p with { CausalOperationBinding = false }),
    ("unsupported_profile", p => p with { Profile = RuntimeWitnessRequestProfile.Unsupported }),
    ("no_certified_profile", p => p with { ProfileCapability = false }),
    ("untrusted_destination", p => p with { DestinationProcessPinned = false })
}) Check(name, () => { var t = Begin(); var root = Root(Scope(t.Root.Scope.Session));
    Equal(false, t.Ledger.Reserve(root, mutate(Pause(root.Scope)), out _).Ready);
    Equal("PROVISIONAL", t.Ledger.Status(t.Ticket).State);
});
foreach (var (name, mutate) in new (string, Func<RuntimeWitnessRootFacts, RuntimeWitnessRootFacts>)[] {
    ("no_ack", r => r with { AckValid = false }), ("unbound", r => r with { RootBound = false }),
    ("synthetic_root", r => r with { RootTrusted = false }), ("ancestor_target", r => r with { RawTargetExact = false }),
    ("empty_occurrence", r => r with { Occurrence = 0 })
}) Check(name, () => { var t = Begin(); var root = mutate(Root(Scope(t.Root.Scope.Session)));
    Equal(false, t.Ledger.Reserve(root, Pause(root.Scope), out _).Ready);
});
foreach (var (name, mutate) in new (string, Func<RuntimeWitnessReceiverFacts, RuntimeWitnessReceiverFacts>)[] {
    ("copied_trace", r => r with { IncomingTrace = "f".PadLeft(32, 'f') }),
    ("copied_parent", r => r with { IncomingParent = "f".PadLeft(16, 'f') }),
    ("wrong_process", r => r with { ProcessInstance = Guid.NewGuid() }),
    ("unverified_process", r => r with { ProcessPinned = false }),
    ("wrong_session", r => r with { Session = Guid.NewGuid() }),
    ("zero_span", r => r with { ServerSpan = new('0', 16) }),
    ("same_span", r => r with { ServerSpan = r.IncomingParent }),
    ("zero_sequence", r => r with { Sequence = 0 }), ("zero_request", r => r with { ServerRequest = 0 })
}) Check(name, () => { var t = Begin(); Equal(false, t.Ledger.MatchReceiver(t.Ticket, mutate(Receiver(t.Ticket))).Ready); });
Check("seal_required", () => { var t = Begin(); t.Ledger.MatchReceiver(t.Ticket, Receiver(t.Ticket));
    Equal("UNVERIFIED_RW_S2_SEAL_MISSING", t.Ledger.Commit(t.Ticket, t.Root, true, true, true, 1).Code);
});
foreach (var which in new[] { "send", "response", "complete", "fence" }) Check("lifetime_" + which, () => {
    var t = Begin(); t.Ledger.MatchReceiver(t.Ticket, Receiver(t.Ticket));
    Equal("UNVERIFIED_RW_S2_LIFETIME_INCOMPLETE", t.Ledger.Commit(t.Ticket, t.Root with { Sealed = true },
        which != "send", which != "response", which != "complete", which == "fence" ? 0 : 1).Code);
});
Check("parallel_entries_and_sequence_fence", () => {
    var t = Begin(); Bind(t); var root = Root(Scope(t.Root.Scope.Session) with { WebProcessInstance = t.Root.Scope.WebProcessInstance });
    t.Ledger.Reserve(root, Pause(root.Scope), out var second);
    Equal("TRACE_STOPPED_RW_S2_RECEIVER_SEQUENCE_REPLAY", t.Ledger.MatchReceiver(second!, Receiver(second!, 1, 2) with { ServerSpan = "2222222222222222" }).Code);
    Equal("BOUND", t.Ledger.Status(t.Ticket).State);
});
Check("parallel_valid_entries_preserved", () => {
    var t = Begin(); Bind(t); var root = Root(Scope(t.Root.Scope.Session) with { WebProcessInstance = t.Root.Scope.WebProcessInstance });
    Equal("PROVISIONAL", t.Ledger.Reserve(root, Pause(root.Scope), out var second).State);
    Equal("MATCHED", t.Ledger.MatchReceiver(second!, Receiver(second!, 2, 2)).State);
    Equal("BOUND", t.Ledger.Commit(second!, root with { Sealed = true }, true, true, true, 2).State);
    Equal("BOUND", t.Ledger.Status(t.Ticket).State);
});
Check("server_request_substitution_revokes_both", () => {
    var t = Begin(); Bind(t); var root = Root(Scope(t.Root.Scope.Session) with { WebProcessInstance = t.Root.Scope.WebProcessInstance });
    t.Ledger.Reserve(root, Pause(root.Scope), out var second);
    Equal("TRACE_STOPPED_RW_S2_TICKET_REPLAY", t.Ledger.MatchReceiver(second!, Receiver(second!, 2, 1)).Code);
    Equal("TRACE_STOPPED", t.Ledger.Status(t.Ticket).State);
});
string NativeJson(object value) => System.Text.Json.JsonSerializer.Serialize(value);
void NativeRequest(RuntimeWitnessRequestTransport transport, string id = "native-request") => transport.Observe("Network.requestWillBeSent",
    NativeJson(new { requestId = id, frameId = transport.Context.Frame, loaderId = transport.Context.Loader, type = "Fetch", request = new { url = "http://127.0.0.1:32123/first", method = "GET" } }));
string NativePause() => NativeJson(new { requestId = "pause-domain", networkId = "native-request", frameId = "frame", resourceType = "Fetch",
    request = new { url = "http://127.0.0.1:32123/first", method = "GET", headers = new Dictionary<string, string>() } });
void NativeComplete(RuntimeWitnessRequestTransport transport, RuntimeWitnessTransportHandle handle)
{
    transport.Observe("Network.requestWillBeSentExtraInfo", NativeJson(new { requestId = "native-request", headers = new { traceparent = handle.TraceParent } }));
    transport.Observe("Network.responseReceived", NativeJson(new { requestId = "native-request", frameId = "frame", loaderId = "loader", type = "Fetch", response = new {
        fromDiskCache = false, fromServiceWorker = false, fromPrefetchCache = false } }));
    transport.Observe("Network.loadingFinished", NativeJson(new { requestId = "native-request" }));
}
(RuntimeWitnessRootBinding Ledger, RuntimeWitnessRootFacts Root, RuntimeWitnessTicket Ticket,
    RuntimeWitnessRequestTransport Transport, RuntimeWitnessTransportHandle Native) BeginTransport()
{
    var context = new RuntimeWitnessBrowserContext(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(), "frame", "loader");
    var transport = new RuntimeWitnessRequestTransport(context, new Uri("http://127.0.0.1:32123/"));
    var ledger = new RuntimeWitnessRootBinding(context.Session);
    RuntimeWitnessRootFacts? root = null; RuntimeWitnessTicket? ticket = null;
    transport.BeforeContinue = (_, handle) => {
        root = Root(new(context.Session, Guid.NewGuid(), Guid.NewGuid(), context.BrowserTarget, context.FrameInstance,
            context.Document, context.Generation, handle.RequestInstance, 1, 0, context.WebProcessCandidate));
        Equal(true, transport.IsAwaitingContinuation(handle));
        Equal("PROVISIONAL", ledger.ReserveTransport(root, Pause(root.Scope), transport, handle, out ticket).State);
        Equal(handle.TraceParent, ticket!.TraceParentForTransport);
    };
    NativeRequest(transport);
    var native = transport.PauseAsync(NativePause(), _ => Task.CompletedTask).GetAwaiter().GetResult()!;
    Equal(false, transport.IsAwaitingContinuation(native));
    return (ledger, root!, ticket!, transport, native);
}
void BindTransport((RuntimeWitnessRootBinding Ledger, RuntimeWitnessRootFacts Root, RuntimeWitnessTicket Ticket,
    RuntimeWitnessRequestTransport Transport, RuntimeWitnessTransportHandle Native) t)
{
    NativeComplete(t.Transport, t.Native);
    Equal("MATCHED", t.Ledger.MatchReceiver(t.Ticket, Receiver(t.Ticket, request: 937)).State);
    Equal("BOUND", t.Ledger.Commit(t.Ticket, t.Root with { Sealed = true }, true, true, true, 1).State);
}
Check("native_handle_identity_adopted_before_continue", () => {
    var t = BeginTransport(); Equal(t.Native.TraceId, t.Ticket.TraceId); Equal(t.Native.ClientSpanId, t.Ticket.ClientSpanId);
    BindTransport(t); Equal("BOUND", t.Ledger.Status(t.Ticket).State);
});
Check("native_handle_cannot_be_reserved_after_send", () => {
    var t = BeginTransport(); var freshLedger = new RuntimeWitnessRootBinding(t.Root.Scope.Session);
    Equal("UNVERIFIED_RW_S2_TRANSPORT_RESERVATION_LATE", freshLedger.ReserveTransport(t.Root, Pause(t.Root.Scope), t.Transport, t.Native, out _).Code);
    Equal("PROVISIONAL", t.Ledger.Status(t.Ticket).State);
});
Check("native_handle_reused_under_new_attempt_revokes_original", () => {
    var t = BeginTransport(); BindTransport(t); var other = t.Root with { Scope = t.Root.Scope with { Attempt = 2 } };
    Equal("TRACE_STOPPED_RW_S2_TICKET_REPLAY", t.Ledger.ReserveTransport(other, Pause(other.Scope), t.Transport, t.Native, out _).Code);
    Equal("TRACE_STOPPED", t.Ledger.Status(t.Ticket).State);
});
foreach (var (name, mutate) in scopeMutations)
    Check("native_handle_scope_" + name, () => {
        var t = BeginTransport(); var other = t.Root with { Scope = mutate(t.Root.Scope) };
        Equal(false, t.Ledger.ReserveTransport(other, Pause(other.Scope), t.Transport, t.Native, out _).Ready);
    });
Check("native_scope_lookalike_handle_has_no_authority", () => {
    var t = BeginTransport(); var copy = new RuntimeWitnessTransportHandle(t.Native.Context);
    var other = t.Root with { Scope = t.Root.Scope with { RequestInstance = copy.RequestInstance } };
    Equal("UNVERIFIED_RW_S2_TRANSPORT_HANDLE_MISMATCH", t.Ledger.ReserveTransport(other, Pause(other.Scope), t.Transport, copy, out _).Code);
    Equal("PROVISIONAL", t.Ledger.Status(t.Ticket).State);
});
Check("native_handle_foreign_collector_refused", () => {
    var t = BeginTransport(); var foreign = new RuntimeWitnessRequestTransport(t.Native.Context, new Uri("http://127.0.0.1:32123/"));
    Equal("UNVERIFIED_RW_S2_TRANSPORT_HANDLE_MISMATCH", t.Ledger.ReserveTransport(t.Root, Pause(t.Root.Scope), foreign, t.Native, out _).Code);
    Equal("PROVISIONAL", t.Ledger.Status(t.Ticket).State);
});
Check("native_lifetime_cannot_be_faked_with_commit_boolean", () => {
    var t = BeginTransport(); Equal("MATCHED", t.Ledger.MatchReceiver(t.Ticket, Receiver(t.Ticket)).State);
    Equal("UNVERIFIED_RW_S2_LIFETIME_INCOMPLETE", t.Ledger.Commit(t.Ticket, t.Root with { Sealed = true }, true, true, true, 1).Code);
    NativeComplete(t.Transport, t.Native); Equal("UNVERIFIED", t.Ledger.Status(t.Ticket).State);
});
Check("native_late_replay_revokes_bound_ticket", () => {
    var t = BeginTransport(); BindTransport(t); t.Transport.Observe("Network.loadingFinished", NativeJson(new { requestId = "native-request" }));
    Equal("TRACE_STOPPED_RW_S2_TRANSPORT_REPLAY", t.Ledger.Status(t.Ticket).Code);
});
Check("native_epoch_close_revokes_bound_ticket", () => {
    var t = BeginTransport(); BindTransport(t); t.Transport.Close();
    Equal("UNVERIFIED_RW_S2_TRANSPORT_UNAVAILABLE", t.Ledger.Status(t.Ticket).Code);
});
Check("null_native_handle_cannot_fall_back_to_random_ticket", () => {
    var t = BeginTransport(); Equal("UNVERIFIED_RW_S2_TRANSPORT_HANDLE_MISMATCH", t.Ledger.ReserveTransport(t.Root, Pause(t.Root.Scope), t.Transport, null!, out var absent).Code);
    Equal(null, absent);
});
Console.WriteLine($"PASS={passed} FAIL=0 WRONG_CONFIRMED=0 SCOPE=SYNTHETIC_HOST_LEDGER");
