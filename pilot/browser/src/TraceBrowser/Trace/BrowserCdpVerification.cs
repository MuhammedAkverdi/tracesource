using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

/// <summary>V12.7-A7: status of the independent browser-native check of one A6 operation.</summary>
internal static class BrowserCdpStatus
{
    public const string Schema = "trace.a7.browser-cdp-verification/1";
    public const string Verified = "BROWSER_CDP_VERIFIED";
    public const string A6ClaimRequired = "UNVERIFIED_BROWSER_A6_CLAIM_REQUIRED";
    public const string NoOperation = "UNVERIFIED_BROWSER_NO_A6_OPERATION";
    public const string Unavailable = "UNVERIFIED_BROWSER_CDP_UNAVAILABLE";
    public const string Limit = "UNVERIFIED_BROWSER_EVIDENCE_LIMIT";
    public const string Generation = "UNVERIFIED_BROWSER_DOCUMENT_GENERATION";
    public const string Frame = "UNVERIFIED_BROWSER_FRAME";
    public const string NotObserved = "UNVERIFIED_BROWSER_REQUEST_NOT_OBSERVED";
    public const string Ambiguous = "UNVERIFIED_BROWSER_REQUEST_AMBIGUOUS";
    public const string Multiplicity = "UNVERIFIED_BROWSER_REQUEST_MULTIPLICITY";
    public const string InitiatorAmbiguous = "UNVERIFIED_BROWSER_INITIATOR_AMBIGUOUS";
    public const string InitiatorIncomplete = "UNVERIFIED_BROWSER_INITIATOR_INCOMPLETE";
    public const string Method = "UNVERIFIED_BROWSER_METHOD_MISMATCH";
    public const string Route = "UNVERIFIED_BROWSER_ROUTE_MISMATCH";
    public const string Origin = "UNVERIFIED_BROWSER_ORIGIN_UNSUPPORTED";
    public const string SourceAuthority = NetworkStatus.SourceAuthority;
}

internal sealed record BrowserCdpVerification(string OperationId, string? CallsiteId, string Status, string? BrowserRequest);

/// <summary>
/// A7 result for one interaction. It is a second opinion on A6 operations only:
/// it never creates an operation, never changes an A6 status and claims nothing
/// beyond "the browser itself reported this request initiation".
/// </summary>
internal sealed record BrowserCdpEvidence(string State, string Reason, string? InteractionId, string? DocumentGeneration,
    int BrowserRequestEvents, IReadOnlyList<BrowserCdpVerification> Verifications)
{
    public string Schema => BrowserCdpStatus.Schema;
    public int VerifiedCount => Verifications.Count(item => item.Status == BrowserCdpStatus.Verified);
    public static BrowserCdpEvidence Unavailable(string reason) => new("UNVERIFIED", reason, null, null, 0, []);
}

/// <summary>
/// Host-known identity of TRACE's own document-start script: V8's script hash
/// (SHA-256 of the injected text) and the exact locations where it calls the
/// captured native fetch and invokes an observed listener.
/// </summary>
internal sealed record TraceScriptIdentity(string Sha256, (int Line, int Column) FetchCall, IReadOnlyList<(int Line, int Column)> ListenerCalls)
{
    private const string FetchCallText = "const result = apply(nativeFetch, this, arguments);";
    private static readonly string[] ListenerCallTexts =
        ["const value = apply(handler, this, arguments);", "const value = apply(method, handler, arguments);"];

    public static TraceScriptIdentity? From(string? injected)
    {
        if (injected is null) return null;
        var fetch = Locate(injected, FetchCallText);
        var listeners = ListenerCallTexts.Select(text => Locate(injected, text)).ToArray();
        if (fetch is null || listeners.Any(item => item is null)) return null;
        return new TraceScriptIdentity(Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(injected))), fetch.Value,
            listeners.Select(item => item!.Value).ToArray());
    }

    // The CDP location of a call frame is the start of the callee (`apply`), 0-based.
    private static (int Line, int Column)? Locate(string text, string statement)
    {
        var at = text.IndexOf(statement, StringComparison.Ordinal);
        if (at < 0 || text.IndexOf(statement, at + 1, StringComparison.Ordinal) >= 0) return null;
        at += statement.IndexOf("apply(", StringComparison.Ordinal);
        var lineStart = text.LastIndexOf('\n', at - 1) + 1;
        return (text.AsSpan(0, at).Count('\n'), at - lineStart);
    }
}

/// <summary>
/// One Network.requestWillBeSent event reduced, at receipt, to structural facts.
/// The URL, query, fragment, headers, post data, referrer and document URL are
/// never stored: method/route and origin survive only as keyed digests.
/// </summary>
internal sealed record BrowserRequestEvent(string RequestId, bool RedirectHop, string? FrameId, string? LoaderId, string? Type,
    string? InitiatorType, string Method, string? OriginDigest, string? RouteDigest, IReadOnlyList<(string Script, int Line, int Column)> Frames,
    bool StackIncomplete)
{
    public string Fingerprint => string.Join('|', FrameId, LoaderId, Type, InitiatorType, Method, OriginDigest, RouteDigest, StackIncomplete,
        string.Join(';', Frames.Select(item => item.Script + ":" + item.Line + ":" + item.Column)));
}

/// <summary>The bounded browser-native candidate universe of one armed interaction.</summary>
internal sealed class BrowserCdpWindow
{
    internal readonly Dictionary<string, BrowserRequestEvent> Initiations = new(StringComparer.Ordinal);
    internal readonly HashSet<string> Conflicted = new(StringComparer.Ordinal);
    internal CoreWebView2? Core { get; init; }
    internal int Events { get; set; }
    internal bool Overflow { get; set; }
    internal bool Collecting { get; set; } = true;
    internal bool Closed { get; set; }
    /// <summary>A newer arm opened its own window before this one was closed: collection may be cut short.</summary>
    internal bool Superseded { get; set; }
    internal string? Failure { get; set; }
    internal string? MainFrameId { get; set; }
    internal string? LoaderId { get; set; }
    internal string? OriginDigest { get; set; }
}

/// <summary>
/// V12.7-A7 host-only browser-native observer. Its only inputs are CDP events the
/// WebView2 host receives itself (Network.requestWillBeSent for request instances,
/// Debugger.scriptParsed for script identity); nothing the page posts, stores or
/// logs reaches it. It never mutates, intercepts, delays or re-routes a request:
/// no Fetch domain, no headers, no cache or service-worker switches.
/// </summary>
internal sealed class BrowserCdpVerifier
{
    public const int MaxRequestEvents = 2048;
    public const int StackCapture = 64;
    public const int MaxScripts = 200000;
    private static readonly Regex Hex64 = new("^[a-f0-9]{64}$", RegexOptions.CultureInvariant);
    private readonly object _gate = new();
    private readonly byte[] _key = RandomNumberGenerator.GetBytes(32);
    private readonly Dictionary<string, (string Hash, string? FrameId, string? UrlPath)> _scripts = new(StringComparer.Ordinal);
    private CoreWebView2? _core;
    private BrowserCdpWindow? _window;
    private string? _failure;
    private int _runtimeWitnessNetworkLeases;

    private sealed class NetworkLease(BrowserCdpVerifier owner) : IDisposable
    {
        private BrowserCdpVerifier? _owner = owner;
        public void Dispose()
        {
            var value = Interlocked.Exchange(ref _owner, null);
            if (value is not null) lock (value._gate) value._runtimeWitnessNetworkLeases--;
        }
    }

    // A separate opt-in native collector needs Network response/completion after
    // the A7 initiation fence. It cannot modify the A7 decision or own Runtime.
    internal IDisposable? RetainRuntimeWitnessNetwork(CoreWebView2 core)
    {
        lock (_gate)
        {
            if (_core is null || core is null || _failure is not null || !ReferenceEquals(_core, core)) return null;
            _runtimeWitnessNetworkLeases++;
            return new NetworkLease(this);
        }
    }

    public BrowserCdpVerifier(TraceScriptIdentity? traceScript = null) => TraceScript = traceScript;

    public TraceScriptIdentity? TraceScript { get; private set; }
    public string State { get { lock (_gate) return _failure is null && _core is not null && TraceScript is not null ? "READY" : "UNAVAILABLE"; } }
    public string? Failure { get { lock (_gate) return _failure; } }

    /// <summary>Installs the host receivers once per WebView. A second WebView is refused.</summary>
    public async Task<bool> AttachAsync(CoreWebView2 core)
    {
        TraceScript ??= TraceScriptIdentity.From(EventRegistrationController.InjectedScript());
        lock (_gate)
        {
            if (_core is not null)
            {
                if (ReferenceEquals(_core, core)) return _failure is null;
                _failure ??= "BROWSER_CDP_WEBVIEW_MISMATCH";
                return false;
            }
            _core = core;
            if (TraceScript is null) _failure ??= "BROWSER_CDP_TRACE_SCRIPT_UNKNOWN";
        }
        try
        {
            core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent").DevToolsProtocolEventReceived += (_, args) => OnRequest(core, args.ParameterObjectAsJson);
            core.GetDevToolsProtocolEventReceiver("Debugger.scriptParsed").DevToolsProtocolEventReceived += (_, args) => OnScript(args.ParameterObjectAsJson);
            // Replays every live script to this receiver as well (identity only).
            await core.CallDevToolsProtocolMethodAsync("Debugger.enable", "{}").ConfigureAwait(true);
        }
        catch (Exception error) when (error is System.Runtime.InteropServices.COMException or InvalidOperationException or ArgumentException or ObjectDisposedException)
        {
            lock (_gate) _failure ??= "BROWSER_CDP_ATTACH_FAILED";
        }
        lock (_gate) return _failure is null;
    }

    /// <summary>Opens the candidate universe of one arm, before the arm is installed.</summary>
    public async Task<BrowserCdpWindow> OpenAsync(CoreWebView2 core)
    {
        var window = new BrowserCdpWindow { Core = core };
        lock (_gate)
        {
            if (_window is not null) { _window.Collecting = false; _window.Superseded = true; }
            _window = window;
            if (_failure is not null) window.Failure = BrowserCdpStatus.Unavailable;
            else if (_core is null || !ReferenceEquals(_core, core)) { window.Failure = BrowserCdpStatus.Unavailable; if (_core is not null) _failure ??= "BROWSER_CDP_WEBVIEW_MISMATCH"; }
        }
        if (window.Failure is not null) return window;
        try
        {
            // Post data is never copied into the event; DevTools keeps no bodies.
            await core.CallDevToolsProtocolMethodAsync("Network.enable",
                "{\"maxPostDataSize\":0,\"maxResourceBufferSize\":0,\"maxTotalBufferSize\":0}").ConfigureAwait(true);
            // Without an enabled Runtime domain V8 captures one initiator frame only.
            await core.CallDevToolsProtocolMethodAsync("Runtime.enable", "{}").ConfigureAwait(true);
            await core.CallDevToolsProtocolMethodAsync("Runtime.setMaxCallStackSizeToCapture",
                "{\"size\":" + StackCapture.ToString(CultureInfo.InvariantCulture) + "}").ConfigureAwait(true);
            var frame = await MainFrameAsync(core).ConfigureAwait(true);
            lock (_gate)
            {
                if (frame is null) window.Failure ??= BrowserCdpStatus.Frame;
                else { window.MainFrameId = frame.Value.Id; window.LoaderId = frame.Value.Loader; window.OriginDigest = frame.Value.OriginDigest; }
            }
        }
        catch (Exception error) when (error is System.Runtime.InteropServices.COMException or InvalidOperationException or ArgumentException or ObjectDisposedException)
        {
            lock (_gate) window.Failure ??= BrowserCdpStatus.Unavailable;
        }
        return window;
    }

    /// <summary>
    /// Ends collection after the A2 seal. A renderer-handled CDP command is answered
    /// only after every notification the renderer emitted before it, so the click's
    /// own request event (emitted synchronously inside the listener) is collected.
    /// </summary>
    public async Task CloseAsync(BrowserCdpWindow window)
    {
        var core = window.Core;
        try
        {
            if (window.Failure is null && core is not null)
            {
                await core.CallDevToolsProtocolMethodAsync("Runtime.getHeapUsage", "{}").ConfigureAwait(true);
                var frame = await MainFrameAsync(core).ConfigureAwait(true);
                lock (_gate)
                {
                    if (frame is null) window.Failure ??= BrowserCdpStatus.Frame;
                    else if (frame.Value.Id != window.MainFrameId || frame.Value.Loader != window.LoaderId) window.Failure ??= BrowserCdpStatus.Generation;
                }
            }
        }
        catch (Exception error) when (error is System.Runtime.InteropServices.COMException or InvalidOperationException or ArgumentException or ObjectDisposedException)
        {
            lock (_gate) window.Failure ??= BrowserCdpStatus.Unavailable;
        }
        lock (_gate)
        {
            window.Collecting = false;
            window.Closed = true;
            if (ReferenceEquals(_window, window)) _window = null;
        }
        await IdleAsync(core).ConfigureAwait(true);
    }

    /// <summary>Discards an open window without evaluating it (navigation, stop, disarm).</summary>
    public void Discard(BrowserCdpWindow? window)
    {
        if (window is null) return;
        bool current;
        lock (_gate)
        {
            window.Collecting = false;
            current = ReferenceEquals(_window, window);
            if (current) _window = null;
        }
        if (current) _ = IdleAsync(window.Core);
    }

    /// <summary>
    /// Outside a window no request event is collected and V8 captures no deep stacks.
    /// Each disable is sent only while no newer window is open (checked on the same
    /// UI-thread segment that sends it), so a late close never disables a newer arm.
    /// </summary>
    private async Task IdleAsync(CoreWebView2? core)
    {
        if (core is null) return;
        foreach (var method in new[] { "Runtime.disable", "Network.disable" })
        {
            lock (_gate)
            {
                if (_window is not null) return;
                if (method == "Network.disable" && _runtimeWitnessNetworkLeases > 0) continue;
            }
            try { await core.CallDevToolsProtocolMethodAsync(method, "{}").ConfigureAwait(true); }
            catch (Exception error) when (error is System.Runtime.InteropServices.COMException or InvalidOperationException or ArgumentException or ObjectDisposedException) { }
        }
    }

    private async Task<(string Id, string Loader, string OriginDigest)?> MainFrameAsync(CoreWebView2 core)
    {
        var raw = await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}").ConfigureAwait(true);
        try
        {
            using var document = JsonDocument.Parse(raw);
            var frame = document.RootElement.GetProperty("frameTree").GetProperty("frame");
            var id = frame.GetProperty("id").GetString();
            var loader = frame.GetProperty("loaderId").GetString();
            var origin = frame.GetProperty("securityOrigin").GetString();
            if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(loader) || string.IsNullOrEmpty(origin)) return null;
            return (id, loader, Digest("a7o\0", origin.ToLowerInvariant()));
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException) { return null; }
    }

    internal string Digest(string prefix, string value) =>
        Convert.ToHexStringLower(HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes(prefix + value)));

    /// <summary>The exported opaque browser request identity: never the raw CDP requestId.</summary>
    internal string RequestIdentity(string requestId) => Digest("a7q\0", requestId)[..32];

    private void OnScript(string json)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            var id = root.GetProperty("scriptId").GetString() ?? "";
            var hash = root.GetProperty("hash").GetString() ?? "";
            var url = root.TryGetProperty("url", out var u) ? u.GetString() ?? "" : "";
            string? frame = null;
            if (root.TryGetProperty("executionContextAuxData", out var aux) && aux.ValueKind == JsonValueKind.Object &&
                aux.TryGetProperty("frameId", out var f) && f.ValueKind == JsonValueKind.String) frame = f.GetString();
            ScriptParsed(id, hash, frame, url);
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            lock (_gate) _failure ??= "BROWSER_CDP_SCRIPT_REPORT_UNREADABLE";
        }
    }

    /// <summary>Script identity only: hash, owning frame and the URL path (query/fragment dropped).</summary>
    internal void ScriptParsed(string id, string hash, string? frameId, string url)
    {
        string? path = null;
        if (url.Length > 0 && Uri.TryCreate(url, UriKind.Absolute, out var parsed)) path = parsed.AbsolutePath;
        lock (_gate)
        {
            if (id.Length == 0 || !Hex64.IsMatch(hash)) return;
            if (_scripts.Count >= MaxScripts && !_scripts.ContainsKey(id)) { _failure ??= "BROWSER_CDP_SCRIPT_LIMIT"; return; }
            _scripts[id] = (hash, frameId, path);
        }
    }

    private void OnRequest(CoreWebView2 core, string json)
    {
        BrowserCdpWindow? window;
        lock (_gate) window = _window;
        if (window is null || !window.Collecting || !ReferenceEquals(window.Core, core)) return;
        BrowserRequestEvent? parsed;
        try { parsed = Parse(json); }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or FormatException) { parsed = null; }
        Record(window, parsed);
    }

    /// <summary>Adds one received event to the window. A null event is an unreadable report.</summary>
    internal void Record(BrowserCdpWindow window, BrowserRequestEvent? item)
    {
        lock (_gate)
        {
            if (!window.Collecting) return;
            if (window.Overflow) return;
            if (++window.Events > MaxRequestEvents) { window.Overflow = true; window.Initiations.Clear(); return; }
            if (item is null) { window.Failure ??= BrowserCdpStatus.Unavailable; return; }
            if (item.RedirectHop) return; // a redirect hop is not a new initiation
            if (window.Initiations.TryGetValue(item.RequestId, out var existing))
            {
                if (existing.Fingerprint != item.Fingerprint) window.Conflicted.Add(item.RequestId);
                return;
            }
            window.Initiations[item.RequestId] = item;
        }
    }

    /// <summary>Reads only the fields A7 needs. Everything else in the event is dropped here.</summary>
    internal BrowserRequestEvent Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        var requestId = root.GetProperty("requestId").GetString();
        if (string.IsNullOrEmpty(requestId)) throw new FormatException();
        var request = root.GetProperty("request");
        var rawMethod = request.GetProperty("method").GetString() ?? "";
        var method = rawMethod is "GET" or "POST" ? rawMethod : "OTHER";
        string? originDigest = null, routeDigest = null;
        if (Uri.TryCreate(request.GetProperty("url").GetString(), UriKind.Absolute, out var url) && url.Scheme is "http" or "https")
        {
            originDigest = Digest("a7o\0", url.GetLeftPart(UriPartial.Authority).ToLowerInvariant());
            // A route is comparable only without query or fragment; the digest is keyed and one-way.
            var fragment = request.TryGetProperty("urlFragment", out var fr) && fr.ValueKind == JsonValueKind.String && (fr.GetString() ?? "").Length > 0;
            if (url.Query.Length == 0 && url.Fragment.Length == 0 && !fragment) routeDigest = Digest("a7r\0", method + "\0" + url.AbsolutePath);
        }
        var frames = new List<(string Script, int Line, int Column)>();
        var incomplete = true;
        string? initiatorType = null;
        if (root.TryGetProperty("initiator", out var initiator) && initiator.ValueKind == JsonValueKind.Object)
        {
            initiatorType = initiator.TryGetProperty("type", out var t) ? t.GetString() : null;
            if (initiator.TryGetProperty("stack", out var stack) && stack.ValueKind == JsonValueKind.Object &&
                stack.TryGetProperty("callFrames", out var callFrames) && callFrames.ValueKind == JsonValueKind.Array)
            {
                var count = callFrames.GetArrayLength();
                foreach (var frame in callFrames.EnumerateArray())
                {
                    if (frames.Count >= StackCapture) break;
                    frames.Add((frame.GetProperty("scriptId").GetString() ?? "", frame.GetProperty("lineNumber").GetInt32(), frame.GetProperty("columnNumber").GetInt32()));
                }
                // V8 captured at most StackCapture frames: a full stack may have been cut.
                incomplete = count == 0 || count >= StackCapture;
            }
        }
        return new BrowserRequestEvent(requestId, root.TryGetProperty("redirectResponse", out var redirect) && redirect.ValueKind == JsonValueKind.Object,
            root.TryGetProperty("frameId", out var frameId) ? frameId.GetString() : null,
            root.TryGetProperty("loaderId", out var loader) ? loader.GetString() : null,
            root.TryGetProperty("type", out var type) ? type.GetString() : null,
            initiatorType, method, originDigest, routeDigest, frames, incomplete);
    }

    private enum Relation { None, Excluded, Candidate, Unresolved }

    /// <summary>
    /// Decides every A6 operation against the whole candidate universe of the window.
    /// Only an A6 CONFIRMED operation can be verified. A request "touches" callsite C
    /// when any captured initiator frame is C's exact script (hash, owning frame, URL)
    /// and line/column. The A6 request R has, by construction, TRACE's fetch call as
    /// frame 0, C as frame 1 and TRACE's listener invocation as its last frame (it ran
    /// synchronously inside a listener invoked by a native dispatch). A touching event
    /// is excluded only by browser-native evidence that it cannot be R; every other
    /// touching event competes. Exactly one candidate and no competitor verifies.
    /// </summary>
    public BrowserCdpEvidence Evaluate(BrowserCdpWindow? window, NetworkCausalityEvidence? network, NetworkCausalitySet? set)
    {
        if (network is null) return BrowserCdpEvidence.Unavailable(BrowserCdpStatus.A6ClaimRequired);
        if (network.Operations.Count == 0)
            return new BrowserCdpEvidence("UNVERIFIED", BrowserCdpStatus.NoOperation, network.InteractionId, network.DocumentGeneration, window?.Events ?? 0, []);
        Dictionary<string, BrowserRequestEvent> initiations;
        HashSet<string> conflicted;
        string? failure;
        Dictionary<string, (string Hash, string? FrameId, string? UrlPath)> scripts;
        lock (_gate)
        {
            failure = window is null ? BrowserCdpStatus.Unavailable
                : window.Overflow ? BrowserCdpStatus.Limit
                : window.Superseded ? BrowserCdpStatus.Unavailable
                : window.Failure ?? (_failure is not null ? BrowserCdpStatus.Unavailable
                : !window.Closed ? BrowserCdpStatus.Unavailable
                : TraceScript is null || set?.IsReady != true ? BrowserCdpStatus.Unavailable : null);
            initiations = window is null ? [] : new Dictionary<string, BrowserRequestEvent>(window.Initiations, StringComparer.Ordinal);
            conflicted = window is null ? [] : new HashSet<string>(window.Conflicted, StringComparer.Ordinal);
            scripts = failure is null ? new Dictionary<string, (string, string?, string?)>(_scripts, StringComparer.Ordinal) : [];
        }
        var sites = set?.Callsites.Where(item => item.Support == "SUPPORTED").ToDictionary(item => item.Id, StringComparer.Ordinal) ?? [];
        var perSite = network.Operations.Where(item => item.Status == NetworkStatus.Confirmed && item.CallsiteId is not null)
            .GroupBy(item => item.CallsiteId!, StringComparer.Ordinal).ToDictionary(group => group.Key, group => group.Count(), StringComparer.Ordinal);
        var results = new List<BrowserCdpVerification>();
        foreach (var operation in network.Operations.OrderBy(item => item.Sequence))
        {
            if (operation.Status != NetworkStatus.Confirmed || operation.CallsiteId is null)
            {
                results.Add(new BrowserCdpVerification(operation.OperationId, null, BrowserCdpStatus.A6ClaimRequired, null));
                continue;
            }
            string status;
            string? identity = null;
            if (failure is not null) status = failure;
            else if (!sites.TryGetValue(operation.CallsiteId, out var site)) status = BrowserCdpStatus.Unavailable;
            else if (perSite[operation.CallsiteId] > 1) status = BrowserCdpStatus.Multiplicity;
            else (status, identity) = Decide(window!, site, sites.Values, initiations, conflicted, scripts);
            results.Add(new BrowserCdpVerification(operation.OperationId, operation.CallsiteId, status, identity));
        }
        var verified = results.Any(item => item.Status == BrowserCdpStatus.Verified);
        return new BrowserCdpEvidence(verified ? "VERIFIED" : "UNVERIFIED",
            results.FirstOrDefault(item => item.Status != BrowserCdpStatus.Verified)?.Status ?? BrowserCdpStatus.Verified,
            network.InteractionId, network.DocumentGeneration, window?.Events ?? 0, results);
    }

    private (string Status, string? Identity) Decide(BrowserCdpWindow window, NetworkCallsite site, IEnumerable<NetworkCallsite> allSites,
        Dictionary<string, BrowserRequestEvent> initiations, HashSet<string> conflicted,
        Dictionary<string, (string Hash, string? FrameId, string? UrlPath)> scripts)
    {
        var trace = TraceScript!;
        var urlSuffix = new Regex("^[^?#]*/" + Regex.Escape(site.UrlPath) + "$", RegexOptions.CultureInvariant);
        bool AtSite((string Script, int Line, int Column) frame, NetworkCallsite target, Regex suffix) =>
            scripts.TryGetValue(frame.Script, out var script) && script.Hash == target.ServedSha256 && script.UrlPath is { } path &&
            suffix.IsMatch(path) && frame.Line + 1 == target.Line && frame.Column == target.Column;
        bool TopScript((string Script, int Line, int Column) frame) =>
            scripts.TryGetValue(frame.Script, out var script) && script.FrameId == window.MainFrameId;
        bool TraceAt((string Script, int Line, int Column) frame, (int Line, int Column) at) =>
            scripts.TryGetValue(frame.Script, out var script) && script.Hash == trace.Sha256 && script.FrameId == window.MainFrameId &&
            frame.Line == at.Line && frame.Column == at.Column;
        bool ListenerBottom(BrowserRequestEvent item) => item.Frames.Count > 0 && trace.ListenerCalls.Any(at => TraceAt(item.Frames[^1], at));

        var candidates = new List<BrowserRequestEvent>();
        var unresolved = 0;
        var incomplete = false;
        foreach (var item in initiations.Values)
        {
            if (!item.Frames.Any(frame => AtSite(frame, site, urlSuffix))) continue;
            var relation = Relation.Unresolved;
            if (item.FrameId != window.MainFrameId || item.LoaderId != window.LoaderId) relation = Relation.Excluded;
            else if (conflicted.Contains(item.RequestId)) relation = Relation.Unresolved;
            else if (!item.StackIncomplete && !ListenerBottom(item)) relation = Relation.Excluded;
            else if (!item.StackIncomplete && item.Frames.Count >= 3 && ListenerBottom(item) && TraceAt(item.Frames[0], trace.FetchCall) &&
                     AtSite(item.Frames[1], site, urlSuffix) && TopScript(item.Frames[1]) &&
                     item.Type == "Fetch" && item.InitiatorType == "script") relation = Relation.Candidate;
            if (relation == Relation.Candidate) candidates.Add(item);
            else if (relation == Relation.Unresolved) { unresolved++; incomplete |= item.StackIncomplete; }
        }
        if (candidates.Count == 0 && unresolved == 0) return (BrowserCdpStatus.NotObserved, null);
        if (candidates.Count != 1 || unresolved > 0)
            return (candidates.Count == 0 && incomplete ? BrowserCdpStatus.InitiatorIncomplete : BrowserCdpStatus.Ambiguous, null);
        var chosen = candidates[0];
        // The application frame must name exactly one analyzed callsite.
        var named = allSites.Count(other => AtSite(chosen.Frames[1], other,
            new Regex("^[^?#]*/" + Regex.Escape(other.UrlPath) + "$", RegexOptions.CultureInvariant)));
        if (named != 1) return (BrowserCdpStatus.InitiatorAmbiguous, null);
        if (chosen.OriginDigest is null || chosen.OriginDigest != window.OriginDigest) return (BrowserCdpStatus.Origin, null);
        if (chosen.Method != site.Method) return (BrowserCdpStatus.Method, null);
        if (chosen.RouteDigest is null || chosen.RouteDigest != Digest("a7r\0", site.Method + "\0" + site.Route)) return (BrowserCdpStatus.Route, null);
        return (BrowserCdpStatus.Verified, RequestIdentity(chosen.RequestId));
    }

    /// <summary>Test oracle only: the exported identity a raw CDP request id maps to.</summary>
    internal string IdentityForTest(string requestId) => RequestIdentity(requestId);
}
