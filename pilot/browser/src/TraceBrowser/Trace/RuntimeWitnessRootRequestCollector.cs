using Trace.RuntimeWitness.ControllerComposition;

namespace Trace.Browser.Trace;

// These handles are host-only. Candidate completion is deliberately distinct from
// a controller/source claim, an OS transport receipt, or a certified root profile.
internal sealed class RuntimeWitnessRootRequestHandle(RuntimeWitnessTransportHandle transport)
{
    internal RuntimeWitnessTransportHandle Transport { get; } = transport;
    public override string ToString() => "RuntimeWitnessRootRequestHandle(host-only)";
}

internal sealed record RuntimeWitnessRootRequestResult(string State, string Code);

/// <summary>
/// Links the actual pre-continuation transport handle to an authenticated A2 arm
/// and the same A6 stream/A7 native initiation. Never selects by URL/time/trace,
/// never waits for SEAL at the pause, and never certifies A8, a raw source node,
/// native default action, CLR invocation, or OS destination/receiver delivery.
/// All terminal entries/arm identities survive until Close for replay rejection.
/// The browser adapter calls this on its UI thread, like the A6 stream itself.
/// </summary>
internal sealed class RuntimeWitnessRootRequestCollector
{
    private sealed class Arm(ExecutionAuthority authority, NetworkCausalityStream stream,
        NetworkCausalityRegistry registry, BrowserCdpVerifier verifier, BrowserCdpWindow window)
    {
        internal readonly ExecutionAuthority Authority = authority;
        internal readonly NetworkCausalityStream Stream = stream;
        internal readonly NetworkCausalityRegistry Registry = registry;
        internal readonly BrowserCdpVerifier Verifier = verifier;
        internal readonly BrowserCdpWindow Window = window;
        internal readonly NetworkCausalitySet? Set = registry.Set;
        internal bool Superseded;
        internal NavigationCausalityStream? Navigation;
        internal NavigationCdpVerifier? NavigationVerifier;
        internal NavigationCdpWindow? NavigationWindow;
    }

    private sealed class Entry(RuntimeWitnessRootRequestHandle handle, string nativeId, Arm arm,
        RuntimeWitnessArmObservation observation, long started)
    {
        internal readonly RuntimeWitnessRootRequestHandle Handle = handle;
        internal readonly string NativeId = nativeId;
        internal readonly Arm Arm = arm;
        internal readonly RuntimeWitnessArmObservation Observation = observation;
        internal readonly long Started = started;
        internal bool Complete;
        internal RuntimeWitnessRootRequestResult? Failure;
        internal ITrustedBrowserRequest? K1Root;
    }

    private readonly RuntimeWitnessRequestTransport _transport;
    private readonly int _capacity;
    private readonly long _leaseMs;
    private readonly Func<long> _now;
    private readonly Dictionary<RuntimeWitnessTransportHandle, Entry> _entries = [];
    private readonly Dictionary<ExecutionAuthority, Arm> _arms = [];
    private readonly Action<string, RuntimeWitnessTransportHandle> _capture;
    private Arm? _active;
    private bool _closed;

    internal RuntimeWitnessRootRequestCollector(RuntimeWitnessRequestTransport transport,
        int capacity = 256, long leaseMs = 10000, Func<long>? monotonicMs = null)
    {
        if (capacity is < 1 or > 4096 || leaseMs is < 1 or > 60000)
            throw new ArgumentOutOfRangeException(nameof(capacity));
        if (transport.BeforeContinue is not null) throw new InvalidOperationException("RW_S2_ROOT_COLLECTOR_ALREADY_OPEN");
        _transport = transport; _capacity = capacity; _leaseMs = leaseMs;
        _now = monotonicMs ?? (() => Environment.TickCount64);
        _capture = Capture;
        transport.BeforeContinue = _capture;
    }

    internal RuntimeWitnessRootRequestResult BeginArm(ExecutionAuthority authority, NetworkCausalityStream stream,
        NetworkCausalityRegistry registry, BrowserCdpVerifier verifier, BrowserCdpWindow window)
        => BeginArmCore(authority, stream, registry, verifier, window, true);

    private RuntimeWitnessRootRequestResult BeginArmCore(ExecutionAuthority authority, NetworkCausalityStream stream,
        NetworkCausalityRegistry registry, BrowserCdpVerifier verifier, BrowserCdpWindow window, bool requireSet)
    {
        if (_closed) return Failure("CONTEXT_CLOSED", true);
        if (_arms.TryGetValue(authority, out var replay))
        {
            replay.Superseded = true;
            foreach (var entry in _entries.Values.Where(e => ReferenceEquals(e.Arm, replay)))
                Reject(entry, "ARM_REPLAY", true);
            return Failure("ARM_REPLAY", true);
        }
        if (_arms.Count >= _capacity) return Failure("CAPACITY");
        if (!stream.BelongsTo(authority) || !WindowScope(window) || window.Closed || window.Superseded ||
            window.Failure is not null || requireSet && registry.Set?.IsReady != true)
            return Failure("ARM_SCOPE_MISMATCH");
        // A later arm does not erase an independently sealed predecessor. An
        // unsealed predecessor cannot be retroactively attached to the new input.
        if (_active is { } previous && !previous.Authority.Evaluate().IsSealed) previous.Superseded = true;
        _active = new Arm(authority, stream, registry, verifier, window);
        _arms.Add(authority, _active);
        return new("PROVISIONAL", "RW_S2_ROOT_ARM_OPEN");
    }

    internal RuntimeWitnessRootRequestResult BeginNavigationArm(ExecutionAuthority authority, NetworkCausalityStream stream,
        NetworkCausalityRegistry registry, BrowserCdpVerifier verifier, BrowserCdpWindow window,
        NavigationCausalityStream navigation, NavigationCdpVerifier navVerifier, NavigationCdpWindow navWindow)
    {
        if (!navigation.BelongsTo(authority) || navWindow.Closed || navWindow.Superseded || navWindow.Failure != null ||
            navWindow.MainFrameId != _transport.Context.Frame || navWindow.InitialLoaderId != _transport.Context.Loader)
            return Failure("NAV_SCOPE_MISMATCH");
        // NAV does not require an A6 source set; its independently bound document
        // request is re-evaluated from the authenticated stream and native window.
        var result = BeginArmCore(authority, stream, registry, verifier, window, false);
        if (result.State == "PROVISIONAL" && _active is { } arm) {
            arm.Navigation = navigation; arm.NavigationVerifier = navVerifier; arm.NavigationWindow = navWindow;
        }
        return result;
    }

    internal void EndArm(ExecutionAuthority authority)
    {
        if (_active is { } active && ReferenceEquals(active.Authority, authority)) _active = null;
    }

    private bool WindowScope(BrowserCdpWindow window) =>
        window.MainFrameId == _transport.Context.Frame && window.LoaderId == _transport.Context.Loader;
    internal async Task AwaitCaptureScopeAsync()
    {
        long deadline = Environment.TickCount64 + 250;
        while (!_closed && _active is { } arm && !arm.Window.Closed &&
            arm.Authority.ObserveRuntimeWitnessArm() == null && Environment.TickCount64 < deadline)
            await Task.Delay(10);
        // Only the authenticated root observation can admit capture. This
        // accommodates independent WebMessage/CDP delivery, never awaits SEAL.
    }

    private void Capture(string nativeId, RuntimeWitnessTransportHandle transport)
    {
        if (_closed || _active is not { } arm || arm.Superseded || _entries.Count >= _capacity ||
            !ReferenceEquals(_transport.HandleForNetworkRequest(nativeId), transport) ||
            (_transport.DocumentLoader(transport) != null) != (arm.Navigation != null) ||
            transport.Context != _transport.Context || !WindowScope(arm.Window)) return;
        if (_entries.TryGetValue(transport, out var previous)) { Reject(previous, "REQUEST_REPLAY", true); return; }
        var observation = arm.Authority.ObserveRuntimeWitnessArm();
        if (observation is null || arm.Window.Closed || arm.Window.Superseded || arm.Window.Failure is not null)
            return;
        // SEAL can arrive before native Fetch delivery on a different channel.
        // It is never awaited. A7 must still prove the exact synchronous root
        // operation, and the ticket is captured before the continue/send command.
        _entries.Add(transport, new Entry(new(transport), nativeId, arm, observation with { Sealed = false }, _now()));
    }

    internal RuntimeWitnessRootRequestHandle? HandleFor(RuntimeWitnessTransportHandle? transport) =>
        !_closed && transport is not null && _entries.TryGetValue(transport, out var entry) ? entry.Handle : null;

    internal RuntimeWitnessRootRequestHandle? SingleCompletedFor(ExecutionAuthority authority)
    {
        var entries = _entries.Values.Where(e => ReferenceEquals(e.Arm.Authority, authority)).ToArray();
        return !_closed && entries.Length == 1 && Status(entries[0].Handle).State == "ROOT_REQUEST_CANDIDATE_COMPLETE"
            ? entries[0].Handle : null;
    }
    internal string ArmStatusCode(ExecutionAuthority authority)
    {
        var entries = _entries.Values.Where(e => ReferenceEquals(e.Arm.Authority, authority)).ToArray();
        if (entries.Length != 1) return "UNVERIFIED_RW_S2_PRODUCT_ROOT_CARDINALITY";
        var code = Status(entries[0].Handle).Code;
        // Only the collector's fixed enum/code is exposed, never protocol data.
        return code.EndsWith("_TRANSPORT_INVALID", StringComparison.Ordinal)
            ? _transport.Status(entries[0].Handle.Transport).Code : code;
    }
    internal bool BrowserLifetimeFor(ExecutionAuthority authority)
    {
        var entries = _entries.Values.Where(e => ReferenceEquals(e.Arm.Authority, authority)).ToArray();
        return !_closed && entries.Length == 1 && _transport.BrowserLifetimeComplete(entries[0].Handle.Transport);
    }

    // Product authority exists only during the private, freshly revalidated
    // broker transaction. An enum, imported subject or retained root cannot
    // grant it before/after that synchronous consumption boundary.
    private RuntimeWitnessBrowserBridge.ProductTransaction? certified;
    internal T? ConsumeProduct<T>(RuntimeWitnessRootRequestHandle handle, RuntimeWitnessBrowserBridge.ProductTransaction transaction,
        Func<ITrustedBrowserRequest, T> consume) where T : class
    {
        if (certified != null || !transaction.Matches(this, handle) || Status(handle).State != "ROOT_REQUEST_CANDIDATE_COMPLETE") return null;
        var root = TrustedRequest(handle); if (root == null) return null;
        try { certified = transaction; return consume(root); }
        finally { certified = null; }
    }

    // One immutable K1 handle per actual captured native request. It retains this
    // collector, so later replay/epoch/lifetime failures revoke the same read.
    // No constructor accepts a receipt, authority boolean or caller identity.
    internal ITrustedBrowserRequest? TrustedRequest(RuntimeWitnessRootRequestHandle? handle)
    {
        const string armPrefix = "trace-arm-";
        if (_closed || handle is null || !_entries.TryGetValue(handle.Transport, out var entry) ||
            !ReferenceEquals(entry.Handle, handle) || !entry.Observation.Arm.StartsWith(armPrefix, StringComparison.Ordinal) ||
            !Guid.TryParseExact(entry.Observation.Arm.AsSpan(armPrefix.Length), "N", out var arm)) return null;
        var context = handle.Transport.Context;
        return entry.K1Root ??= new K1Candidate(this, handle, new(context.Session, arm, arm, context.BrowserTarget,
            context.FrameInstance, context.Document, context.Generation, handle.Transport.RequestInstance, 1, 0,
            context.WebProcessCandidate, handle.Transport.TraceId, handle.Transport.ClientSpanId));
    }
    private sealed class K1Candidate(RuntimeWitnessRootRequestCollector owner, RuntimeWitnessRootRequestHandle handle,
        BrowserRequestIdentity identity) : ITrustedBrowserRequest
    {
        public BrowserRequestIdentity Identity => identity;
        public RootAuthority Authority => owner.certified?.Matches(owner, handle) == true &&
            owner.Status(handle).State == "ROOT_REQUEST_CANDIDATE_COMPLETE" ? RootAuthority.CertifiedProduct : RootAuthority.Unavailable;
        public RootState Read() => owner.Status(handle).State switch {
            "ROOT_REQUEST_CANDIDATE_COMPLETE" => RootState.Complete,
            "PROVISIONAL" => RootState.Pending,
            "TRACE_STOPPED" => RootState.Stopped,
            _ => RootState.Unverified
        };
    }

    // Always re-read both producers. A late duplicate/epoch/replay invalidates a
    // previously completed candidate; a completed boolean is never authority.
    internal RuntimeWitnessRootRequestResult Status(RuntimeWitnessRootRequestHandle? handle)
    {
        if (_closed) return Failure("CONTEXT_CLOSED", true);
        if (handle is null || !_entries.TryGetValue(handle.Transport, out var entry) || !ReferenceEquals(entry.Handle, handle))
            return Failure("HANDLE_UNKNOWN");
        if (entry.Failure is { } terminal) return terminal;
        var now = _now();
        if (now < entry.Started) return Reject(entry, "CLOCK_REGRESSION", true);
        if (!entry.Complete && now - entry.Started >= _leaseMs) return Reject(entry, "EXPIRED");
        var arm = entry.Arm;
        if (arm.Superseded) return Reject(entry, "ARM_SUPERSEDED", true);
        if (!WindowScope(arm.Window) || arm.Window.Superseded) return Reject(entry, "DOCUMENT_MISMATCH", true);
        if (!ReferenceEquals(arm.Registry.Set, arm.Set)) return Reject(entry, "SNAPSHOT_MISMATCH");
        var current = arm.Authority.ObserveRuntimeWitnessArm();
        if (current is null || current with { Sealed = false } != entry.Observation)
            return Reject(entry, "ROOT_MISMATCH", true);
        var browser = _transport.Status(handle.Transport);
        if (browser.State is "UNVERIFIED" or "TRACE_STOPPED")
            return Reject(entry, "TRANSPORT_INVALID", browser.State == "TRACE_STOPPED");
        if (!current.Sealed) return new("PROVISIONAL", "RW_S2_ROOT_SEAL_PENDING");
        var execution = arm.Authority.Evaluate();
        var nativeForm = arm.Navigation is not null && arm.NavigationVerifier is not null && arm.NavigationWindow is not null &&
            arm.Authority.HasAuthoritativeNativeRoot;
        if (!execution.IsSealed || execution.RootTrusted != true ||
            execution.RuntimeHandlerExecution != ExecutionProvenance.Confirmed && !nativeForm)
            return Reject(entry, "ROOT_EXECUTION_MISSING");
        if (arm.Navigation is { } navigation && arm.NavigationVerifier is { } navVerifier && arm.NavigationWindow is { } navWindow) {
            if (!navWindow.Closed) return new("PROVISIONAL", "RW_S2_ROOT_NAV_FENCE_PENDING");
            if (navWindow.Superseded || navWindow.Failure != null) return Reject(entry, "NAV_WINDOW_INVALID");
            var raw = navigation.Evaluate(execution);
            var native = navVerifier.Evaluate(navWindow, raw);
            var bound = raw.BindBrowser(native);
            var facts = bound.Facts.Where(f => f.Status == NavigationStatus.Confirmed).ToArray();
            var navMatches = native.Verifications.Where(v => v.Status == NavigationCdpStatus.Verified &&
                v.BrowserRequest == navVerifier.RequestIdentity(entry.NativeId) &&
                v.BrowserFrame == NavigationCdpVerifier.BrowserIdentity("frame", handle.Transport.Context.Frame) &&
                v.BrowserLoader == NavigationCdpVerifier.BrowserIdentity("loader", _transport.DocumentLoader(handle.Transport) ?? "")).ToArray();
            if (bound.State != "CONFIRMED" || bound.InteractionId != current.Arm || bound.DocumentGeneration != current.Document + ":" + current.Epoch ||
                bound.Facts.Count != 1 || facts.Length != 1 || navMatches.Length != 1 || navMatches[0].FactId != facts[0].FactId)
                return Reject(entry, "NAV_CAUSAL_REQUEST_MISMATCH");
            if (!_transport.BrowserLifetimeComplete(handle.Transport)) return new("PROVISIONAL", "RW_S2_ROOT_BROWSER_LIFETIME_PENDING");
            entry.Complete = true;
            return new("ROOT_REQUEST_CANDIDATE_COMPLETE", "RW_S2_ROOT_REQUEST_CANDIDATE_COMPLETE");
        }
        if (!arm.Stream.HasRuntimeWitnessEvaluation) return new("PROVISIONAL", "RW_S2_ROOT_CAUSAL_FENCE_PENDING");
        var network = arm.Stream.ReevaluateForRuntimeWitness(arm.Authority, arm.Registry);
        if (network.InteractionId != current.Arm || network.DocumentGeneration != current.Document + ":" +
            current.Epoch.ToString(System.Globalization.CultureInfo.InvariantCulture) ||
            network.State != "CONFIRMED") return Reject(entry, "CAUSAL_OPERATION_MISSING");
        if (!arm.Window.Closed) return new("PROVISIONAL", "RW_S2_ROOT_BROWSER_FENCE_PENDING");
        var a7 = arm.Verifier.Evaluate(arm.Window, network, arm.Set);
        var nativeIdentity = arm.Verifier.RequestIdentity(entry.NativeId);
        var matches = a7.Verifications.Where(v => v.Status == BrowserCdpStatus.Verified && v.BrowserRequest == nativeIdentity).ToArray();
        if (matches.Length != 1) return Reject(entry, "REQUEST_OPERATION_MISMATCH");
        var operation = network.Operations.SingleOrDefault(op => op.OperationId == matches[0].OperationId);
        if (operation is null || operation.Status != NetworkStatus.Confirmed || operation.CallsiteId != matches[0].CallsiteId ||
            !arm.Authority.IsExactRootExecution(operation.ExecutionId)) return Reject(entry, "CAUSAL_OPERATION_MISSING");
        // The causal candidate needs browser lifetime, not a send certificate.
        // Early ExtraInfo may leave transport metadata provisional; GR/receiver
        // delivery and controller promotion remain separately unavailable.
        if (!_transport.BrowserLifetimeComplete(handle.Transport))
            return new("PROVISIONAL", "RW_S2_ROOT_BROWSER_LIFETIME_PENDING");
        entry.Complete = true;
        return new("ROOT_REQUEST_CANDIDATE_COMPLETE", "RW_S2_ROOT_REQUEST_CANDIDATE_COMPLETE");
    }

    internal void Close()
    {
        _closed = true; _active = null; _entries.Clear(); _arms.Clear();
        if (_transport.BeforeContinue == _capture) _transport.BeforeContinue = null;
    }

    private static RuntimeWitnessRootRequestResult Failure(string suffix, bool stopped = false) =>
        new(stopped ? "TRACE_STOPPED" : "UNVERIFIED", $"{(stopped ? "TRACE_STOPPED" : "UNVERIFIED")}_RW_S2_ROOT_{suffix}");
    private static RuntimeWitnessRootRequestResult Reject(Entry entry, string suffix, bool stopped = false) =>
        entry.Failure = Failure(suffix, stopped);
}
