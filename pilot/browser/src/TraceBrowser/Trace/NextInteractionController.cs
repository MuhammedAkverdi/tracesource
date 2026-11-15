using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

internal enum ArmState
{
    Armed,
    InstallFailed,
    UnsupportedFrameContext,
    BridgeNotConnected,
    ListenerNotAttached
}

/// <summary>Outcome of one armed interaction. Exactly one of these is raised per arm.</summary>
internal sealed record InteractionOutcome(string Status, string? Tag, string? TraceId, string? Reason,
    string? Binding = null, CaptureCounters? Counters = null, string? TargetPath = null, StructuralMatch? Structural = null,
    ExecutionProvenance? Execution = null, TemplateOriginEvidence? TemplateOrigin = null, DynamicAttributeEvidence? DynamicAttribute = null,
    DynamicDomEvidence? DynamicDom = null, NetworkCausalityEvidence? NetworkCausality = null, BrowserCdpEvidence? BrowserCdp = null,
    NavigationCausalityEvidence? NavigationCausality = null, NavigationCdpEvidence? NavigationCdp = null,
    LiveSourceAuthorityEvidence? LiveSource = null, string? InteractionKind = null, long StartedTimestamp = 0, UiSourceClaimDecision? UiSource = null)
{
    public const string Captured = "CAPTURED";
    public const string Observed = "OBSERVED_UNVERIFIED";
    public const string Stopped = "TRACE_STOPPED";
}

/// <summary>
/// One arm, one interaction, then automatic disarm (V10 section 8).
///
/// The same object drives the operator UI and the --self-test acceptance run, so
/// the behaviour that is tested is the behaviour that ships. A second click cannot
/// be captured without re-arming, a navigation while armed cancels the arm, and an
/// arm expires after 30 seconds.
/// </summary>
internal sealed class NextInteractionController : IDisposable
{
    public const int TimeoutMilliseconds = 30000;

    private readonly CoreWebView2 _webView;
    private readonly object _gate = new();
    private int _sourceCompletionGeneration;
    private readonly JqueryRuntimeIdentity _jqueryIdentity = new();
    private readonly Task _jqueryReady;

    private string? _nonce;
    private string? _pendingNonce;
    // V12.7-A2 FIX1: host-side execution authority of the current (or pending) arm.
    private ExecutionAuthority? _authority;
    private ExecutionAuthority? _pendingAuthority;
    private UiBindingSet? _pendingBindings;
    private UiBindingSet? _armedBindings;
    // V12.7-A3: the template origin set and the closure's TRACET1 stream of the arm.
    private TemplateOriginSet? _pendingOrigins;
    private TemplateOriginSet? _armedOrigins;
    private TemplateOriginStream? _pendingOriginStream;
    private TemplateOriginStream? _originStream;
    private TemplateOriginStream? _streamingOrigin;
    // V12.7-A4: the attribute origin set and the closure's TRACET4 stream of the arm.
    private AttributeOriginSet? _pendingAttributes;
    private AttributeOriginSet? _armedAttributes;
    private DynamicAttributeStream? _pendingAttributeStream;
    private DynamicAttributeStream? _attributeStream;
    private DynamicAttributeStream? _streamingAttribute;
    // V12.7-A5: the closure's TRACET5 stream of the arm.
    private DynamicDomStream? _pendingDomStream;
    private DynamicDomStream? _domStream;
    private DynamicDomStream? _streamingDom;
    private NetworkCausalityStream? _pendingNetworkStream;
    private NetworkCausalityStream? _networkStream;
    private NetworkCausalityStream? _streamingNetwork;
    // V12.7-A7: the browser-native candidate universe of the pending/armed interaction.
    private BrowserCdpWindow? _pendingBrowserWindow;
    private BrowserCdpWindow? _browserWindow;
    // V12.7 NAV: the authenticated navigation witness stream and its A7 browser universe.
    private NavigationCausalityStream? _pendingNavStream;
    private NavigationCausalityStream? _navStream;
    private NavigationCausalityStream? _streamingNav;
    private NavigationCdpWindow? _pendingNavWindow;
    private NavigationCdpWindow? _navWindow;
    // V12.7-A8: the document the pending/armed interaction belongs to (no collection state).
    private LiveSourceWindow? _pendingLiveWindow;
    private LiveSourceWindow? _liveWindow;
    private long _pendingJqueryEpoch, _jqueryEpoch;
    // The arm whose closure messages are routed to its authority. It stays set
    // after the capture, until the next arm, so the stream can finish with SEAL.
    private ExecutionAuthority? _streaming;
    private TaskCompletionSource<ArmState>? _pendingReady;
    private System.Timers.Timer? _timeout;
    private bool _disposed;
    // Native frame history covers parser-created closed shadow trees, which a
    // document MutationObserver and window.frames cannot enumerate.
    private bool _selectHistoryComplete, _selectFrameSeen, _selectPendingFrameSeen;
    private ulong? _selectPendingNavigation;
    private long _selectDocumentGeneration;

    public NextInteractionController(CoreWebView2 webView)
    {
        _webView = webView;
        _jqueryReady = _jqueryIdentity.AttachAsync(webView);
        _webView.WebMessageReceived += OnWebMessageReceived;

        // Cancelling on navigation belongs to the controller, not to each host that
        // happens to remember to wire it. An arm never survives onto a document the
        // operator did not arm (V10 section 8).
        _webView.NavigationStarting += OnNavigationStarting;
        _webView.ContentLoading += OnContentLoading;
        _webView.FrameCreated += OnFrameCreated;
    }

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs args)
    {
        lock (_gate)
        {
            _pendingReady?.TrySetResult(ArmState.InstallFailed);
            // Do not erase the current document's history on a cancelled or
            // redirected navigation. Only ContentLoading commits a new document.
            if (_selectPendingNavigation != args.NavigationId)
            {
                _selectPendingNavigation = args.NavigationId;
                _selectPendingFrameSeen = false;
            }
        }
        Stop("PAGE_NAVIGATED");
    }

    private void OnContentLoading(object? sender, CoreWebView2ContentLoadingEventArgs args)
    {
        lock (_gate)
        {
            _selectHistoryComplete = _selectPendingNavigation == args.NavigationId;
            _selectFrameSeen = _selectPendingFrameSeen;
            _selectPendingNavigation = null;
            _selectDocumentGeneration++;
        }
    }

    private void OnFrameCreated(object? sender, CoreWebView2FrameCreatedEventArgs args)
    {
        lock (_gate)
        {
            _selectFrameSeen = true;
            if (_selectPendingNavigation is not null) _selectPendingFrameSeen = true;
            _pendingAuthority?.InvalidateSelectRealm();
            _authority?.InvalidateSelectRealm();
            if (_streaming is { } streaming && !streaming.Finished.IsCompleted) streaming.InvalidateSelectRealm();
        }
    }

    private async Task<bool> SelectRealmCleanAsync()
    {
        long generation;
        lock (_gate)
        {
            if (!_selectHistoryComplete || _selectFrameSeen || _selectPendingNavigation is not null) return false;
            generation = _selectDocumentGeneration;
        }
        try
        {
            using var tree = JsonDocument.Parse(await _webView.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}").ConfigureAwait(true));
            var root = tree.RootElement.GetProperty("frameTree");
            var frame = root.GetProperty("frame");
            if (string.IsNullOrEmpty(frame.GetProperty("id").GetString()) || string.IsNullOrEmpty(frame.GetProperty("loaderId").GetString())) return false;
            if (root.TryGetProperty("childFrames", out var children) && (children.ValueKind != JsonValueKind.Array || children.GetArrayLength() != 0)) return false;
            lock (_gate) return _selectHistoryComplete && !_selectFrameSeen && _selectPendingNavigation is null && generation == _selectDocumentGeneration;
        }
        catch (Exception error) when (error is COMException or InvalidOperationException or ObjectDisposedException or JsonException or KeyNotFoundException)
        {
            return false;
        }
    }

    /// <summary>Raised once per arm, on a background thread. Callers marshal as needed.</summary>
    public event Action<InteractionOutcome>? Completed;

    public bool IsArmed
    {
        get { lock (_gate) return _nonce is not null; }
    }

    /// <summary>V12.7-A2 FIX1: the host authority of the most recently captured interaction (local testbed only).</summary>
    public ExecutionAuthority? LastAuthority { get; private set; }

    /// <summary>V12.7-A3: the template origin stream of the most recently captured interaction (local testbed only).</summary>
    public TemplateOriginStream? LastTemplateOriginStream { get; private set; }

    /// <summary>V12.7-A4: the dynamic attribute stream of the most recently captured interaction (local testbed only).</summary>
    public DynamicAttributeStream? LastDynamicAttributeStream { get; private set; }

    /// <summary>V12.7-A5: the dynamic DOM stream of the most recently captured interaction (local testbed only).</summary>
    public DynamicDomStream? LastDynamicDomStream { get; private set; }

    public NetworkCausalityStream? LastNetworkCausalityStream { get; private set; }

    /// <summary>V12.7 NAV: the authenticated navigation witness stream of the most recent interaction.</summary>
    public NavigationCausalityStream? LastNavigationCausalityStream { get; private set; }

    /// <summary>V12.7 NAV: the host-only CDP navigation observer (null: no independent browser verification).</summary>
    public NavigationCdpVerifier? NavigationCdp { get; set; }

    /// <summary>V12.7-A5: the V8 callsite instrumentation of this WebView (null: no callsite authority).</summary>
    public DynamicDomRegistry? DynamicDom { get; set; }
    public NetworkCausalityRegistry? NetworkCausality { get; set; }
    /// <summary>V12.7-A7: the host-only CDP Network observer (null: no independent browser verification).</summary>
    public BrowserCdpVerifier? BrowserCdp { get; set; }
    // Explicit S2 opt-in. Candidate capture cannot change the A1-A8 verdicts or
    // promote a controller/source card; OS/CLR/A8 receipt gates remain separate.
    internal RuntimeWitnessBrowserBridge? RuntimeWitnessBrowser { get; set; }
    /// <summary>V12.7-A8: live source authority of predecessor-confirmed callsites (null: not evaluated).</summary>
    public LiveSourceVerifier? LiveSource { get; set; }
    /// <summary>V12.7-A8: fetches the served-source set after the interaction; the server re-proves the pinned snapshot then.</summary>
    public Func<Task<TemplateOriginSet>>? UiSourceTemplates { get; set; }
    public IUiSourceAuthorityProvider? UiSourceAuthority { get; set; }
    public async Task<InteractionOutcome> RevalidateUiSourceAsync(InteractionOutcome outcome)
    {
        if (outcome.UiSource?.Gate != "PASS") return outcome;
        if (!outcome.UiSource.Confirmed) return outcome with { UiSource = UiSourceClaimDecision.Unverified("GC", "UNVERIFIED_UI_SOURCE_STALE_COMPLETION") };
        try
        {
            var set = UiSourceTemplates is { } read ? await read().ConfigureAwait(true) : null;
            if (set?.IsReady == true && set.SnapshotSha256 == outcome.UiSource.Source?.AnalyzedSnapshotSha256 &&
                set.SetSha256 == outcome.UiSource.SetHash && outcome.UiSource.Confirmed) return outcome;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or InvalidOperationException) { }
        return outcome with { UiSource = UiSourceClaimDecision.Unverified("GC", "UNVERIFIED_UI_SOURCE_STALE_COMPLETION") };
    }

    public Func<Task<LiveSourceAuthoritySet>>? LiveSourceAuthority { get; set; }

    /// <summary>Local testbed only: the authority currently receiving the closure's stream.</summary>
    internal ExecutionAuthority? StreamingAuthority
    {
        get { lock (_gate) return _streaming; }
    }

    /// <summary>The capability this controller authenticates arms with.</summary>
    public HostCapability Capability { get; init; } = HostCapability.Current;

    /// <param name="bindings">BANK HOTFIX 010: validated runtime locators of server-rendered UI.</param>
    /// <param name="templateOrigins">V12.7-A3: the validated template origin set of the server's snapshot.</param>
    /// <param name="attributeOrigins">V12.7-A4: the validated attribute origin set bound to <paramref name="templateOrigins"/>.</param>
    /// <param name="navKind">V12.7 NAV: when set (LINK_NAV/FORM_NATIVE), arms the authenticated navigation witness on this same interaction.</param>
    public async Task<ArmState> ArmAsync(UiBindingSet? bindings = null, bool requireTrusted = true, TemplateOriginSet? templateOrigins = null,
        AttributeOriginSet? attributeOrigins = null, string eventType = "interaction", string? navKind = null)
    {
        Interlocked.Increment(ref _sourceCompletionGeneration);
        var nonce = "trace-next-" + Guid.NewGuid().ToString("N");
        // V12.7-A2 FIX1: a host-random arm id and key. The key and the HMAC
        // authenticators appear only in the separate strict arm/seal/cancel scripts.
        // V12.7 NAV: "submit" is an explicit trusted root type for FORM_NATIVE.
        if (eventType is not ("click" or "change" or "submit" or "blur" or "keyup" or "interaction")) return ArmState.InstallFailed;
        if (navKind is not (null or "LINK_NAV" or "FORM_NATIVE" or "JS_LOCATION")) return ArmState.InstallFailed;
        if (navKind == "LINK_NAV" && eventType != "click" || navKind == "FORM_NATIVE" && eventType != "submit")
            return ArmState.InstallFailed;
        var authority = ExecutionAuthority.Create(Capability, requireTrusted, eventType);
        var originStream = new TemplateOriginStream(authority);
        var attributeStream = new DynamicAttributeStream(authority);
        var domStream = new DynamicDomStream(authority);
        var networkStream = new NetworkCausalityStream(authority);
        var navStream = navKind is null ? null : new NavigationCausalityStream(authority);
        var ready = new TaskCompletionSource<ArmState>(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (_gate)
        {
            if (_nonce is not null || _pendingReady is not null) return ArmState.InstallFailed;
        }
        if (_streamingNav is { } priorNavigation) await priorNavigation.Js.DisposeAsync().ConfigureAwait(true);
        // V12.7-A7: collection opens before the arm exists, so the click's own
        // request can only fall inside it. Being inside it proves nothing.
        var browserWindow = BrowserCdp is { } verifier ? await verifier.OpenAsync(_webView).ConfigureAwait(true) : null;
        // V12.7 NAV: the browser-native navigation universe opens before the arm too.
        var navWindow = navKind is not null && NavigationCdp is { } navVerifier ? await navVerifier.OpenAsync(_webView).ConfigureAwait(true) : null;
        // V12.7-A8: the arm's document (frame, loader, script generation). Read-only.
        var liveWindow = LiveSource is { } live ? await live.OpenAsync(_webView).ConfigureAwait(true) : null;
        var jqueryEpoch = _jqueryIdentity.Epoch;
        lock (_gate)
        {
            if (_nonce is not null || _pendingReady is not null) { BrowserCdp?.Discard(browserWindow); NavigationCdp?.Discard(navWindow); return ArmState.InstallFailed; }
            _pendingNonce = nonce;
            _pendingAuthority = authority;
            _pendingReady = ready;
            _pendingBindings = bindings;
            _pendingOrigins = templateOrigins;
            _pendingOriginStream = originStream;
            _pendingAttributes = attributeOrigins;
            _pendingAttributeStream = attributeStream;
            _pendingDomStream = domStream;
            _pendingNetworkStream = networkStream;
            _pendingNavStream = navStream;
            _pendingBrowserWindow = browserWindow;
            _pendingNavWindow = navWindow;
            _pendingLiveWindow = liveWindow;
            _pendingJqueryEpoch = jqueryEpoch;
        }

        if (RuntimeWitnessBrowser is { } witness && BrowserCdp is { } cdp && NetworkCausality is { } network && browserWindow is not null)
            witness.BeginRootArm(authority, networkStream, network, cdp, browserWindow, navStream, NavigationCdp, navWindow);

        string raw;
        try
        {
            raw = await _webView.ExecuteScriptAsync(CaptureScript.Install(nonce, authority.ArmId, bindings, requireTrusted)).ConfigureAwait(true);
        }
        catch (Exception error) when (error is COMException or InvalidOperationException or ObjectDisposedException)
        {
            ClearPending(ready);
            BrowserCdp?.Discard(browserWindow);
            NavigationCdp?.Discard(navWindow);
            return ArmState.InstallFailed;
        }

        // ExecuteScriptAsync returns the JSON encoding of the script's value.
        var status = ReadStatus(raw);
        if (status != "INSTALLING")
        {
            ClearPending(ready);
            BrowserCdp?.Discard(browserWindow);
            NavigationCdp?.Discard(navWindow);
            return status switch
            {
                "UNSUPPORTED_FRAME_CONTEXT" => ArmState.UnsupportedFrameContext,
                "LIVE_BROWSER_BRIDGE_NOT_CONNECTED" => ArmState.BridgeNotConnected,
                "LIVE_DOM_LISTENER_NOT_ATTACHED" => ArmState.ListenerNotAttached,
                _ => ArmState.InstallFailed
            };
        }

        ArmState result;
        try { result = await ready.Task.WaitAsync(TimeSpan.FromSeconds(12)).ConfigureAwait(true); }
        catch (TimeoutException) { result = ArmState.ListenerNotAttached; }
        ClearPending(ready, retainRootArm: result == ArmState.Armed);
        if (result == ArmState.Armed)
        {
            // The closure installs TRACE's listener only for an authenticated arm and
            // answers with an HMAC acknowledgement that page code cannot produce.
            string? ack;
            try
            {
                var selectRealmClean = eventType != "click" && await SelectRealmCleanAsync().ConfigureAwait(true);
                if (!selectRealmClean) authority.InvalidateSelectRealm();
                ack = ReadString(await _webView.ExecuteScriptAsync(CaptureScript.Arm(authority, selectRealmClean)).ConfigureAwait(true));
            }
            catch (Exception error) when (error is COMException or InvalidOperationException or ObjectDisposedException) { ack = null; }
            if (!authority.AcceptAck(ack)) result = ArmState.ListenerNotAttached;
        }
        // V12.7 NAV: the witness arms only with the HMAC of the same host-issued
        // capability and the exact A2 document identity; a missing/forged witness
        // refuses navigation evidence (fail-closed) rather than weakening the claim.
        if (result == ArmState.Armed && navKind == "JS_LOCATION")
        {
            var hashes = bindings is { SnapshotSha256: not null } && templateOrigins is { IsReady: true, SnapshotSha256: not null } && templateOrigins.SnapshotSha256 == bindings.SnapshotSha256
                ? templateOrigins.AllCandidates.Where(c => c.Class == "LITERAL" && !c.OpenAttributes && !c.InLoop).SelectMany(c => c.Attributes)
                    .Where(a => (a.Name is "onclick" or "onchange") && a.ValueSha256 is not null)
                    .Select(a => Convert.ToHexStringLower(a.ValueSha256!)).ToHashSet(StringComparer.Ordinal)
                : new HashSet<string>(StringComparer.Ordinal);
            await navStream!.Js.PrepareAsync(_webView, Capability, hashes).ConfigureAwait(true);
            if (LiveSourceAuthority is { } readSource && bindings?.SnapshotSha256 is { } snapshot)
            {
                var sourceSet = await readSource().ConfigureAwait(true);
                if (sourceSet.IsReady && sourceSet.SnapshotSha256 == snapshot)
                {
                    var jquery = await _jqueryIdentity.ObserveAsync(jqueryEpoch).ConfigureAwait(true);
                    await navStream.Js.PrepareJqueryAsync(_webView, Capability,
                        sourceSet.Files.Values.Where(f => f.LiveSha256 is not null && f.Flags.Count == 0).Select(f => f.LiveSha256!).ToHashSet(StringComparer.Ordinal),
                        jquery.State == "MATCH_OFFICIAL").ConfigureAwait(true);
                }
            }
        }
        if (result == ArmState.Armed && navKind is not null && navKind != "JS_LOCATION")
        {
            string? navAck;
            try { navAck = ReadString(await _webView.ExecuteScriptAsync(CaptureScript.NavArm(Capability, authority, navKind)).ConfigureAwait(true)); }
            catch (Exception error) when (error is COMException or InvalidOperationException or ObjectDisposedException) { navAck = null; }
            if (!AcceptNavAck(authority, navKind, navAck)) result = ArmState.ListenerNotAttached;
        }
        if (result != ArmState.Armed)
        {
            RuntimeWitnessBrowser?.EndRootArm(authority);
            lock (_gate)
            {
                if (ReferenceEquals(_authority, authority))
                {
                    _nonce = null; _authority = null; _armedBindings = null; _armedOrigins = null; _originStream = null;
                    _armedAttributes = null; _attributeStream = null; _domStream = null; _networkStream = null; _navStream = null;
                    _browserWindow = null; _navWindow = null; _liveWindow = null;
                }
                if (ReferenceEquals(_streaming, authority)) { _streaming = null; _streamingOrigin = null; _streamingAttribute = null; _streamingDom = null; _streamingNetwork = null; _streamingNav = null; }
            }
            BrowserCdp?.Discard(browserWindow);
            NavigationCdp?.Discard(navWindow);
            FireAndForgetCancel(authority);
            if (navKind is not null) FireAndForgetNavCancel(authority);
            return result;
        }

        lock (_gate)
        {
            if (_nonce != nonce) return ArmState.InstallFailed;
            _timeout?.Dispose();
            _timeout = new System.Timers.Timer(TimeoutMilliseconds) { AutoReset = false };
            _timeout.Elapsed += (_, _) => Stop("NEXT_INTERACTION_TIMEOUT");
            _timeout.Start();
        }

        return ArmState.Armed;
    }

    private void ClearPending(TaskCompletionSource<ArmState> ready, bool retainRootArm = false)
    {
        lock (_gate)
        {
            if (!ReferenceEquals(_pendingReady, ready)) return;
            // LISTENER_READY transfers this exact authority into the active arm.
            // Clearing installation bookkeeping must not close its collector
            // before the input/request arrives. Failed setup still closes it;
            // a later ACK failure is handled by ArmAsync's existing failure path.
            if (!retainRootArm && _pendingAuthority is { } pending) RuntimeWitnessBrowser?.EndRootArm(pending);
            _pendingReady = null;
            _pendingNonce = null;
            _pendingAuthority = null;
            _pendingBindings = null;
            _pendingOrigins = null;
            _pendingOriginStream = null;
            _pendingAttributes = null;
            _pendingAttributeStream = null;
            _pendingDomStream = null;
            _pendingNetworkStream = null;
            _pendingNavStream = null;
            _pendingBrowserWindow = null;
            _pendingNavWindow = null;
            _pendingLiveWindow = null;
        }
    }

    /// <summary>
    /// Disarms and reports a stop reason, e.g. PAGE_NAVIGATED. Safe to call when
    /// not armed, in which case nothing is raised.
    /// </summary>
    public void Stop(string reason)
    {
        var js = _navStream?.Js;
        var authority = CurrentAuthority();
        if (authority is not null) RuntimeWitnessBrowser?.EndRootArm(authority);
        var nonce = TakeArm(out var window, out var navWindow);
        BrowserCdp?.Discard(window);
        NavigationCdp?.Discard(navWindow);
        if (nonce is null) return;
        Interlocked.Increment(ref _sourceCompletionGeneration);
        if (authority is not null) { FireAndForgetCancel(authority); FireAndForgetNavCancel(authority); }
        if (js is not null) _ = js.DisposeAsync();
        Completed?.Invoke(new InteractionOutcome(InteractionOutcome.Stopped, null, null, reason));
    }

    /// <summary>Disarms silently, for lock or shutdown.</summary>
    public void Disarm(bool notifyPage = true)
    {
        Interlocked.Increment(ref _sourceCompletionGeneration);
        var js = (_navStream ?? _pendingNavStream)?.Js;
        ExecutionAuthority? authority;
        lock (_gate)
        {
            authority = _authority ?? _pendingAuthority;
            _pendingReady?.TrySetResult(ArmState.InstallFailed);
        }
        TakeArm(out var window, out var navWindow);
        if (authority is not null) RuntimeWitnessBrowser?.EndRootArm(authority);
        BrowserCdp?.Discard(window);
        NavigationCdp?.Discard(navWindow);
        if (notifyPage && authority is not null) { FireAndForgetCancel(authority); FireAndForgetNavCancel(authority); }
        if (js is not null) _ = js.DisposeAsync();
    }

    private string? TakeArm() => TakeArm(out _, out _);

    /// <summary>Disarms; <paramref name="window"/> is the arm's A7 window, still collecting (the caller closes or discards it).</summary>
    private string? TakeArm(out BrowserCdpWindow? window) => TakeArm(out window, out _);

    private string? TakeArm(out BrowserCdpWindow? window, out NavigationCdpWindow? navWindow)
    {
        lock (_gate)
        {
            window = _browserWindow;
            _browserWindow = null;
            navWindow = _navWindow;
            _navWindow = null;
            if (_nonce is null) return null;
            var nonce = _nonce;
            _nonce = null;
            _authority = null;
            _armedBindings = null;
            _armedOrigins = null;
            _originStream = null;
            _armedAttributes = null;
            _attributeStream = null;
            _domStream = null;
            _networkStream = null;
            _navStream = null;
            _liveWindow = null;
            _timeout?.Stop();
            _timeout?.Dispose();
            _timeout = null;
            return nonce;
        }
    }

    private ExecutionAuthority? CurrentAuthority()
    {
        lock (_gate) return _authority;
    }

    private void FireAndForgetCancel(ExecutionAuthority authority)
    {
        try
        {
            _ = _webView.ExecuteScriptAsync(CaptureScript.Cancel(authority));
        }
        catch (Exception error) when (error is COMException or InvalidOperationException or ObjectDisposedException)
        {
            // The page is already gone; the listener went with it.
        }
    }

    /// <summary>V12.7 NAV: the witness ACK proves the genuine document-start closure
    /// accepted the host capability for this exact arm and document.</summary>
    private bool AcceptNavAck(ExecutionAuthority authority, string kind, string? ack)
    {
        if (ack is null || !ack.StartsWith("ACK|", StringComparison.Ordinal)) return false;
        // The witness ACK is "ACK|document|epoch|flags|mac" (5 fields).
        var parts = ack.Split('|');
        var (document, epoch) = authority.AckIdentity;
        if (parts.Length != 5 || document is null) return false;
        return parts[1] == document && parts[2] == epoch.ToString(System.Globalization.CultureInfo.InvariantCulture) && parts[3].Length == 2 &&
            parts[4] == Capability.Mac($"navack|{authority.ArmId}|{authority.ArmKeyForScript}|{document}|{epoch.ToString(System.Globalization.CultureInfo.InvariantCulture)}|{kind}|{parts[3]}");
    }

    private void FireAndForgetNavCancel(ExecutionAuthority authority)
    {
        try
        {
            _ = _webView.ExecuteScriptAsync(CaptureScript.NavDisarm(Capability, authority));
        }
        catch (Exception error) when (error is COMException or InvalidOperationException or ObjectDisposedException)
        {
        }
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        // V12.7-A2 FIX1: a string message may belong to the closure's authenticated
        // execution stream. The authority decides; anything else is ignored.
        string? text;
        try { text = args.TryGetWebMessageAsString(); }
        catch (Exception error) when (error is ArgumentException or COMException) { text = null; }
        if (text is not null && text.StartsWith(ExecutionAuthority.Prefix, StringComparison.Ordinal))
        {
            ExecutionAuthority? streaming;
            lock (_gate) streaming = _streaming;
            streaming?.OnMessage(text);
            if (streaming?.BoundEventType == "keyup")
            {
                lock (_gate) _timeout?.Stop();
            }
            return;
        }
        // V12.7-A3: its own stream; only the arm key makes a message ours.
        if (text is not null && text.StartsWith(TemplateOriginStream.Prefix, StringComparison.Ordinal))
        {
            TemplateOriginStream? origin;
            lock (_gate) origin = _streamingOrigin;
            origin?.OnMessage(text);
            return;
        }
        // V12.7-A4: its own stream; only the arm key makes a message ours.
        if (text is not null && text.StartsWith(DynamicAttributeStream.Prefix, StringComparison.Ordinal))
        {
            DynamicAttributeStream? attribute;
            lock (_gate) attribute = _streamingAttribute;
            attribute?.OnMessage(text);
            return;
        }
        // V12.7-A5: its own stream; only the arm key makes a message ours.
        if (text is not null && text.StartsWith(DynamicDomStream.Prefix, StringComparison.Ordinal))
        {
            DynamicDomStream? dom;
            lock (_gate) dom = _streamingDom;
            dom?.OnMessage(text);
            return;
        }
        if (text is not null && text.StartsWith(NetworkCausalityStream.Prefix, StringComparison.Ordinal))
        {
            NetworkCausalityStream? network;
            lock (_gate) network = _streamingNetwork;
            network?.OnMessage(text);
            return;
        }
        if (text is not null && (text.StartsWith(NavigationCausalityStream.Prefix, StringComparison.Ordinal) || text.StartsWith(NavigationJsStream.Prefix, StringComparison.Ordinal)))
        {
            NavigationCausalityStream? nav;
            lock (_gate) nav = _streamingNav;
            nav?.OnMessage(text);
            return;
        }

        string json;
        try
        {
            json = args.WebMessageAsJson;
        }
        catch (Exception error) when (error is COMException or ArgumentException)
        {
            return;
        }

        var message = CaptureMessage.Parse(json);
        if (message is null) return;

        lock (_gate)
        {
            if (_pendingReady is { } pending && message.Nonce == _pendingNonce &&
                message.Status is "LISTENER_READY" or "LISTENER_FAILED")
            {
                if (message.Status == "LISTENER_READY")
                {
                    _nonce = message.Nonce;
                    _authority = _pendingAuthority;
                    _streaming = _pendingAuthority;
                    _armedBindings = _pendingBindings;
                    _armedOrigins = _pendingOrigins;
                    _originStream = _pendingOriginStream;
                    _streamingOrigin = _pendingOriginStream;
                    _armedAttributes = _pendingAttributes;
                    _attributeStream = _pendingAttributeStream;
                    _streamingAttribute = _pendingAttributeStream;
                    _domStream = _pendingDomStream;
                    _streamingDom = _pendingDomStream;
                    _networkStream = _pendingNetworkStream;
                    _streamingNetwork = _pendingNetworkStream;
                    _navStream = _pendingNavStream;
                    _streamingNav = _pendingNavStream;
                    _browserWindow = _pendingBrowserWindow;
                    _navWindow = _pendingNavWindow;
                    _liveWindow = _pendingLiveWindow;
                    _jqueryEpoch = _pendingJqueryEpoch;
                }
                pending.TrySetResult(message.Status == "LISTENER_READY" ? ArmState.Armed : ArmState.ListenerNotAttached);
                return;
            }
        }

        // Only the message from the current arm is accepted; anything else the page
        // posts is ignored rather than treated as an interaction.
        lock (_gate)
        {
            if (_nonce is null || message.Nonce != _nonce) return;
        }

        if (message.Status == "FRAME_REJECTED")
        {
            if (TakeArm() is null) return;
            Completed?.Invoke(new InteractionOutcome(
                InteractionOutcome.Stopped, null, null,
                message.Error is "LIVE_UNSUPPORTED_FRAME_ORIGIN" or "LIVE_UNSUPPORTED_FRAME_CONTEXT"
                    ? message.Error : "LIVE_UNSUPPORTED_FRAME_CONTEXT"));
            return;
        }

        if (message.Status != "CAPTURED") return;
        UiBindingSet? armed;
        ExecutionAuthority? authority;
        TemplateOriginSet? origins;
        TemplateOriginStream? originStream;
        AttributeOriginSet? attributes;
        DynamicAttributeStream? attributeStream;
        DynamicDomStream? domStream;
        NetworkCausalityStream? networkStream;
        NavigationCausalityStream? navStream;
        BrowserCdpWindow? browserWindow;
        NavigationCdpWindow? navWindow;
        LiveSourceWindow? liveWindow;
        long jqueryEpoch;
        lock (_gate)
        {
            armed = _armedBindings;
            authority = _authority;
            origins = _armedOrigins;
            originStream = _originStream;
            attributes = _armedAttributes;
            attributeStream = _attributeStream;
            domStream = _domStream;
            networkStream = _networkStream;
            navStream = _navStream;
            browserWindow = _browserWindow;
            navWindow = _navWindow;
            liveWindow = _liveWindow;
            jqueryEpoch = _jqueryEpoch;
        }
        // The window keeps collecting: the listener's request event may still be in flight.
        // Consume the captured arm before publishing. Navigation may now replace
        // the document, but cannot cancel this interaction's authenticated streams
        // or discard the browser windows already transferred to publication.
        if (TakeArm() is null) return;
        _ = PublishAsync(BuildOutcome(message, armed), authority, originStream, origins, attributeStream, attributes, domStream, networkStream,
            navStream, browserWindow, navWindow, liveWindow, jqueryEpoch);
    }

    /// <summary>
    /// V12.7-A2 FIX1: the capture is posted synchronously in the page. The host
    /// then asks the closure to seal (a later renderer task, so the dispatch has
    /// completed) and waits for the authenticated SEAL message. Execution facts
    /// come only from <see cref="ExecutionAuthority.Evaluate"/>; a missing or
    /// refused stream leaves every execution fact UNVERIFIED.
    /// </summary>
    private async Task PublishAsync(InteractionOutcome outcome, ExecutionAuthority? authority, TemplateOriginStream? originStream = null, TemplateOriginSet? origins = null,
        DynamicAttributeStream? attributeStream = null, AttributeOriginSet? attributes = null, DynamicDomStream? domStream = null,
        NetworkCausalityStream? networkStream = null, NavigationCausalityStream? navStream = null, BrowserCdpWindow? browserWindow = null,
        NavigationCdpWindow? navWindow = null, LiveSourceWindow? liveWindow = null, long? jqueryEpoch = null)
    {
        var publicationGeneration = Volatile.Read(ref _sourceCompletionGeneration);
        var startedTimestamp = System.Diagnostics.Stopwatch.GetTimestamp();
        var execution = ExecutionProvenance.Unavailable("EXECUTION_AUTHORITY_UNAVAILABLE");
        var templateOrigin = TemplateOriginEvidence.Unavailable(TemplateOriginStatus.RuntimeEvidenceUnavailable);
        var dynamicAttribute = DynamicAttributeEvidence.Unavailable(DynamicAttributeStatus.RuntimeEvidenceUnavailable);
        var dynamicDom = DynamicDomEvidence.Unavailable(DynamicDomStatus.RuntimeEvidenceUnavailable);
        var networkCausality = NetworkCausalityEvidence.Unavailable(NetworkStatus.Operation);
        var navigationCausality = NavigationCausalityEvidence.Unavailable(NavigationStatus.Interaction);
        var browserCdp = BrowserCdpEvidence.Unavailable(BrowserCdpStatus.Unavailable);
        var navigationCdp = NavigationCdpEvidence.Unavailable(NavigationCdpStatus.Unavailable);
        var liveSource = LiveSourceAuthorityEvidence.Unavailable(LiveSourceStatus.Unavailable);
        if (authority is not null)
        {
            LastAuthority = authority;
            try
            {
                var seal = _webView.ExecuteScriptAsync(CaptureScript.Seal(authority));
                await Task.WhenAny(seal, Task.Delay(SealTimeout)).ConfigureAwait(true);
                await Task.WhenAny(authority.Finished, Task.Delay(SealTimeout)).ConfigureAwait(true);
            }
            catch (Exception error) when (error is COMException or InvalidOperationException or ObjectDisposedException) { }

            execution = authority.Evaluate();
            // V12.7-A3: the closure posts its TRACET1 stream before A2's SEAL, so it is complete here.
            if (originStream is not null)
            {
                LastTemplateOriginStream = originStream;
                if (originStream.RequiresM2 && LiveSource is { } m2Live && LiveSourceAuthority is { } m2Source)
                {
                    try
                    {
                        var sourceSet = await m2Source().ConfigureAwait(true);
                        originStream.M2Verified = origins?.SnapshotSha256 == originStream.M2Snapshot &&
                            await m2Live.VerifyM2Async(liveWindow, originStream, sourceSet).ConfigureAwait(true);
                    }
                    catch (Exception e) when (e is COMException or InvalidOperationException or ObjectDisposedException) { originStream.M2Verified = false; }
                }
                templateOrigin = originStream.Evaluate(execution, origins);
            }
            // V12.7-A4: TRACET4 is posted right after TRACET1, also before SEAL.
            if (attributeStream is not null)
            {
                LastDynamicAttributeStream = attributeStream;
                dynamicAttribute = attributeStream.Evaluate(execution, originStream, origins, attributes);
            }
            // V12.7-A5: TRACET5 is posted right after TRACET4, before SEAL. Every CDP
            // breakpoint resolution emitted before this point is handled first.
            if (domStream is not null)
            {
                LastDynamicDomStream = domStream;
                var registry = DynamicDom;
                var barrier = registry is not null && await registry.BarrierAsync().ConfigureAwait(true);
                dynamicDom = domStream.Evaluate(execution, originStream, origins, registry, barrier);
            }
            if (networkStream is not null)
            {
                LastNetworkCausalityStream = networkStream;
                var registry = NetworkCausality;
                var barrier = registry is not null && await registry.BarrierAsync().ConfigureAwait(true);
                networkCausality = networkStream.Evaluate(execution, registry, barrier);
            }
            // V12.7 NAV: the witness stream is complete (BEGIN/FACT/END are posted
            // synchronously before the default action). The host grammar decides; the
            // A2 root execution binds the record to the exact armed interaction.
            if (navStream is not null)
            {
                if (navStream.Js.EnteredDelegatedSourceHash is { } handlerHash && LiveSourceAuthority is { } readNavigationSource)
                {
                    var sourceSet = await readNavigationSource().ConfigureAwait(true);
                    navStream.Js.DelegatedSourceVerified = sourceSet.IsReady && sourceSet.SnapshotSha256 == origins?.SnapshotSha256 &&
                        sourceSet.Files.Values.Any(f => f.LiveSha256 == handlerHash && f.Flags.Count == 0);
                }
                if (navStream.Js.Enabled && templateOrigin.Primary is { Status: TemplateOriginStatus.Confirmed, SourceNodeId: not null } primary &&
                    origins is { IsReady: true, SnapshotSha256: not null } && primary.AnalyzedSnapshotSha256 == origins.SnapshotSha256 &&
                    primary.RuntimeDocumentGeneration == navigationGeneration(authority))
                    navStream.Js.OriginVerified = origins.AllCandidates.Any(c => c.Id == primary.SourceNodeId &&
                        c.Attributes.Any(a => a.Name == "on" + authority.BoundEventType && a.ValueSha256 is not null &&
                            Convert.ToHexStringLower(a.ValueSha256) == navStream.Js.EnteredAttributeHash));
                LastNavigationCausalityStream = navStream;
                navigationCausality = navStream.Evaluate(execution);
            }
            // V12.7 NAV A7: independently verifies a host-confirmed navigation fact.
            if (NavigationCdp is { } navVerifier && navWindow is not null)
            {
                try
                {
                    await navVerifier.CloseAsync(navWindow).ConfigureAwait(true);
                }
                catch (Exception error) when (error is COMException or InvalidOperationException or ObjectDisposedException)
                { navWindow.Failure ??= NavigationCdpStatus.Unavailable; }
                navigationCdp = navVerifier.Evaluate(navWindow, navigationCausality);
                if (RuntimeWitnessBrowser is { } navigationWitness && navigationCausality.BindBrowser(navigationCdp).State == "CONFIRMED")
                    await navigationWitness.WaitForBrowserLifetimeAsync(authority).ConfigureAwait(true);
            }
            else NavigationCdp?.Discard(navWindow);
            navigationCausality = navigationCausality.BindBrowser(navigationCdp);
            if (navStream is not null) await navStream.Js.DisposeAsync().ConfigureAwait(true);
            // V12.7-A7: after A6 has decided. A7 reads A6's result and never changes it.
            if (BrowserCdp is { } verifier && browserWindow is not null)
            {
                if (RuntimeWitnessBrowser is { } witness && networkCausality.State == "CONFIRMED" && networkCausality.Operations.Count == 1)
                    await witness.WaitForBrowserLifetimeAsync(authority).ConfigureAwait(true);
                await verifier.CloseAsync(browserWindow).ConfigureAwait(true);
                browserCdp = verifier.Evaluate(browserWindow, networkCausality, NetworkCausality?.Set);
            }
            else BrowserCdp?.Discard(browserWindow);
            // V12.7-A8: after A5/A6/A7 have decided. A8 reads their results and never changes them.
            // An A8 failure is fail-closed and never withholds the A1-A7 results of the interaction.
            if (LiveSource is { } live)
            {
                try
                {
                    var set = LiveSourceAuthority is { } source ? await source().ConfigureAwait(true) : LiveSourceAuthoritySet.Unavailable("LIVE_SOURCE_AUTHORITY_UNAVAILABLE");
                    liveSource = await live.EvaluateAsync(liveWindow, authority.ArmId, networkCausality, NetworkCausality?.Set, dynamicDom, set).ConfigureAwait(true);
                }
                catch (Exception error) when (error is COMException or InvalidOperationException or ObjectDisposedException or ArgumentException or
                    HttpRequestException or TaskCanceledException or JsonException or FormatException or KeyNotFoundException)
                {
                    liveSource = LiveSourceAuthorityEvidence.Unavailable(LiveSourceStatus.Unavailable);
                }
            }
        }
        else { BrowserCdp?.Discard(browserWindow); NavigationCdp?.Discard(navWindow); }
        // Slice 1: observational identity only; A2's decision remains untouched.
        await _jqueryReady.ConfigureAwait(true);
        execution = execution with { JqueryIdentity = await _jqueryIdentity.ObserveAsync(jqueryEpoch).ConfigureAwait(true) };
        // Close the root before issuing the source receipt; no host root lease
        // may remain active when the completed evidence is consumed.
        if (authority is not null) RuntimeWitnessBrowser?.EndRootArm(authority);
        var uiSource = UiSourceClaimDecision.Unverified("G1", "UNVERIFIED_UI_SOURCE_TRUSTED_ROOT_REQUIRED");
        if (authority is not null && originStream is not null)
        {
            try
            {
                var recomputed = UiSourceTemplates is { } read ? await read().ConfigureAwait(true)
                    : TemplateOriginSet.Unavailable("UI_SOURCE_VERIFIER_UNAVAILABLE");
                uiSource = await UiSourceClaimVerifier.VerifyAsync(new(authority, execution, originStream, templateOrigin, recomputed, liveWindow), UiSourceAuthority).ConfigureAwait(true);
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or InvalidOperationException or ArgumentException)
            { uiSource = UiSourceClaimDecision.Unverified("GV", "UI_SOURCE_VERIFIER_UNAVAILABLE"); }
        }

        if (publicationGeneration != Volatile.Read(ref _sourceCompletionGeneration)) return;
        Completed?.Invoke(outcome with { Execution = execution, TemplateOrigin = templateOrigin, DynamicAttribute = dynamicAttribute, DynamicDom = dynamicDom,
            NetworkCausality = networkCausality, BrowserCdp = browserCdp, NavigationCausality = navigationCausality, NavigationCdp = navigationCdp, LiveSource = liveSource,
            InteractionKind = BrowserSessionSummary.NormalizeKind(authority?.BoundEventType), StartedTimestamp = startedTimestamp, UiSource = uiSource });
    }

    public static readonly TimeSpan SealTimeout = TimeSpan.FromSeconds(5);

    private static string navigationGeneration(ExecutionAuthority authority)
    {
        var (document, epoch) = authority.AckIdentity;
        return document + ":" + epoch.ToString(System.Globalization.CultureInfo.InvariantCulture);
    }

    private static string? ReadString(string executeScriptResult)
    {
        try
        {
            using var document = JsonDocument.Parse(executeScriptResult);
            return document.RootElement.ValueKind == JsonValueKind.String ? document.RootElement.GetString() : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static InteractionOutcome BuildOutcome(CaptureMessage message, UiBindingSet? armed)
    {
        var tag = message.Tag ?? "unknown";
        // BANK V12.6: the page's structural claim is accepted only against the exact
        // server set this arm was installed with.
        var structural = message.Structural?.Authorize(armed);

        if (message.TraceId is null)
        {
            var reason = message.Reason ?? "NO_TRACE_ID";
            var observedOnly = reason is "NO_TRACE_ID" or "LIVE_PAGE_NOT_STATICALLY_INSTRUMENTED";
            return new InteractionOutcome(observedOnly ? InteractionOutcome.Observed : InteractionOutcome.Stopped, tag, null, reason,
                message.Binding, message.Counters, message.TargetPath, structural);
        }

        if (!TraceId.IsValid(message.TraceId))
        {
            // A trace id in any other format is refused outright (V10 section 8).
            return new InteractionOutcome(InteractionOutcome.Stopped, tag, null, "INVALID_TRACE_ID", message.Binding, message.Counters, null, structural);
        }

        return new InteractionOutcome(InteractionOutcome.Captured, tag, message.TraceId, null, message.Binding, message.Counters, null, structural);
    }

    private static string? ReadStatus(string executeScriptResult)
    {
        try
        {
            // The outer value is a JSON string holding the script's own JSON.
            var inner = JsonDocument.Parse(executeScriptResult).RootElement;
            if (inner.ValueKind != JsonValueKind.String) return null;
            var payload = JsonDocument.Parse(inner.GetString()!).RootElement;
            return Js.AsString(Js.Get(payload, "status"));
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;

        Disarm(notifyPage: false);
        try
        {
            _jqueryIdentity.Dispose();
            _webView.WebMessageReceived -= OnWebMessageReceived;
            _webView.NavigationStarting -= OnNavigationStarting;
            _webView.ContentLoading -= OnContentLoading;
            _webView.FrameCreated -= OnFrameCreated;
        }
        catch (COMException)
        {
            // The WebView2 is already torn down.
        }
    }
}
