using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

/// <summary>V12.7 NAV A7: status of the independent browser-native check of one
/// host-confirmed navigation fact.</summary>
internal static class NavigationCdpStatus
{
    public const string Schema = "trace.nav.a7.browser-cdp-verification/1";
    public const string Verified = "BROWSER_NAV_CDP_VERIFIED";
    public const string ClaimRequired = "UNVERIFIED_NAV_BROWSER_CLAIM_REQUIRED";
    public const string NoFact = "UNVERIFIED_NAV_BROWSER_NO_FACT";
    public const string Unavailable = "UNVERIFIED_NAV_BROWSER_CDP_UNAVAILABLE";
    public const string Limit = "UNVERIFIED_NAV_BROWSER_EVIDENCE_LIMIT";
    public const string Frame = "UNVERIFIED_NAV_BROWSER_FRAME";
    public const string NotObserved = "UNVERIFIED_NAV_REQUEST_NOT_STARTED";
    public const string Ambiguous = "UNVERIFIED_NAV_BROWSER_REQUEST_AMBIGUOUS";
    public const string Reason = "UNVERIFIED_NAV_BROWSER_REASON_MISMATCH";
    public const string Method = "UNVERIFIED_NAV_BROWSER_METHOD_MISMATCH";
    public const string Route = "UNVERIFIED_NAV_BROWSER_ROUTE_MISMATCH";
    public const string Origin = "UNVERIFIED_NAV_BROWSER_ORIGIN_UNSUPPORTED";
    public const string WindowOpen = "UNVERIFIED_NAV_BROWSER_WINDOW_OPEN";
    public const string Initiator = "UNVERIFIED_NAV_BROWSER_INITIATOR_UNSUPPORTED";
    public const string NativeRootRequired = "UNVERIFIED_NAV_NATIVE_ROOT_INDEPENDENT_PROOF_REQUIRED";
}

internal sealed record NavigationCdpVerification(string FactId, string Status, string? BrowserRequest,
    string? BrowserFrame = null, string? BrowserLoader = null, string? BrowserScript = null);

internal sealed record NavigationCdpEvidence(string State, string Reason, string? InteractionId, string? DocumentGeneration,
    int BrowserRequestEvents, IReadOnlyList<NavigationCdpVerification> Verifications)
{
    public string Schema => NavigationCdpStatus.Schema;
    public int VerifiedCount => Verifications.Count(item => item.Status == NavigationCdpStatus.Verified);
    public static NavigationCdpEvidence Unavailable(string reason) => new("UNVERIFIED", reason, null, null, 0, []);
}

/// <summary>One browser-native navigation signal reduced at receipt. Raw URLs,
/// query, fragment, post body and headers are never retained; method, origin and
/// route survive only as keyed digests.</summary>
internal sealed record NavigationDirection(string RequestId, string? FrameId, string? Method, string? Type, string? InitiatorType,
    string? OriginDigest, string? RouteDigest, string? Reason, string? LoaderId = null)
{
    internal string? Script { get; init; }
    internal int? Line { get; init; }
    internal bool SoleSynchronousFrame { get; init; }
    internal bool? SameUrl { get; init; }
}

internal sealed record NavigationRequestReason(string Reason, string OriginDigest, string RouteDigest);

internal sealed class NavigationCdpWindow
{
    internal readonly Dictionary<string, NavigationDirection> Documents = new(StringComparer.Ordinal);
    internal readonly HashSet<string> Conflict = new(StringComparer.Ordinal);
    internal readonly HashSet<string> Requested = new(StringComparer.Ordinal);
    internal readonly Dictionary<string, NavigationRequestReason> PendingReasons = new(StringComparer.Ordinal);
    internal bool WindowOpenSeen { get; set; }
    internal int Events { get; set; }
    internal bool Overflow { get; set; }
    internal bool Collecting { get; set; } = true;
    internal bool Closed { get; set; }
    internal bool Superseded { get; set; }
    internal string? Failure { get; set; }
    internal CoreWebView2? Core { get; init; }
    internal string? MainFrameId { get; set; }
    internal string? OriginDigest { get; set; }
    internal string? InitialLoaderId { get; set; }
    internal string? InitialRouteDigest { get; set; }
    internal string? InitialUrlDigest { get; set; }
    internal string? CommittedLoaderId { get; set; }
    internal readonly TaskCompletionSource<bool> NavigationCommitted = new(TaskCreationOptions.RunContinuationsAsynchronously);
}

/// <summary>
/// Host-only browser-native navigation observer. Inputs are CDP events the WebView2
/// host receives itself (Page.frameRequestedNavigation reason, Network.requestWillBeSent
/// Document request, Page.windowOpen). It never mutates, intercepts or re-routes a
/// request and never creates a navigation fact; it only independently verifies a
/// host-confirmed one.
/// </summary>
internal sealed class NavigationCdpVerifier
{
    public const int MaxEvents = 2048;
    private readonly object _gate = new();
    private readonly byte[] _key = RandomNumberGenerator.GetBytes(32);
    private CoreWebView2? _core;
    private NavigationCdpWindow? _window;
    private string? _failure;

    public string State { get { lock (_gate) return _failure is null && _core is not null ? "READY" : "UNAVAILABLE"; } }
    public string? Failure { get { lock (_gate) return _failure; } }

    public async Task<bool> AttachAsync(CoreWebView2 core)
    {
        lock (_gate)
        {
            if (_core is not null)
            {
                if (ReferenceEquals(_core, core)) return _failure is null;
                _failure ??= "NAV_CDP_WEBVIEW_MISMATCH";
                return false;
            }
            _core = core;
        }
        try
        {
            core.GetDevToolsProtocolEventReceiver("Page.frameRequestedNavigation").DevToolsProtocolEventReceived += (_, args) => OnMessage(core, args.ParameterObjectAsJson, "reason");
            core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent").DevToolsProtocolEventReceived += (_, args) => OnMessage(core, args.ParameterObjectAsJson, "request");
            core.GetDevToolsProtocolEventReceiver("Page.windowOpen").DevToolsProtocolEventReceived += (_, args) => OnMessage(core, args.ParameterObjectAsJson, "windowOpen");
            core.GetDevToolsProtocolEventReceiver("Page.frameNavigated").DevToolsProtocolEventReceived += (_, args) => OnMessage(core, args.ParameterObjectAsJson, "committed");
            await core.CallDevToolsProtocolMethodAsync("Page.enable", "{}").ConfigureAwait(true);
            await core.CallDevToolsProtocolMethodAsync("Network.enable",
                "{\"maxPostDataSize\":0,\"maxResourceBufferSize\":0,\"maxTotalBufferSize\":0}").ConfigureAwait(true);
        }
        catch (Exception error) when (error is System.Runtime.InteropServices.COMException or InvalidOperationException or ArgumentException or ObjectDisposedException)
        {
            lock (_gate) _failure ??= "NAV_CDP_ATTACH_FAILED";
        }
        lock (_gate) return _failure is null;
    }

    public async Task<NavigationCdpWindow> OpenAsync(CoreWebView2 core)
    {
        var window = new NavigationCdpWindow { Core = core };
        lock (_gate)
        {
            if (_window is not null) { _window.Collecting = false; _window.Superseded = true; }
            _window = window;
            if (_failure is not null) window.Failure = NavigationCdpStatus.Unavailable;
            else if (_core is null || !ReferenceEquals(_core, core)) { window.Failure = NavigationCdpStatus.Unavailable; if (_core is not null) _failure ??= "NAV_CDP_WEBVIEW_MISMATCH"; }
        }
        if (window.Failure is not null) return window;
        try
        {
            using var tree = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}").ConfigureAwait(true));
            var frame = tree.RootElement.GetProperty("frameTree").GetProperty("frame");
            var id = frame.GetProperty("id").GetString();
            var origin = frame.GetProperty("securityOrigin").GetString();
            var loader = frame.GetProperty("loaderId").GetString();
            lock (_gate)
            {
                if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(origin) || string.IsNullOrEmpty(loader)) window.Failure ??= NavigationCdpStatus.Frame;
                else {
                    window.MainFrameId = id; window.InitialLoaderId = loader; window.OriginDigest = Digest("navo\0", origin.ToLowerInvariant());
                    if (frame.TryGetProperty("url", out var startUrl) && Uri.TryCreate(startUrl.GetString(), UriKind.Absolute, out var initial))
                    {
                        window.InitialRouteDigest = Digest("navr\0", "GET\0" + initial.AbsolutePath);
                        window.InitialUrlDigest = Digest("navu\0", initial.AbsoluteUri);
                    }
                }
            }
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or System.Runtime.InteropServices.COMException or ObjectDisposedException)
        {
            lock (_gate) window.Failure ??= NavigationCdpStatus.Unavailable;
        }
        return window;
    }

    public async Task CloseAsync(NavigationCdpWindow window)
    {
        // Keep collecting until the main-frame loader commits. A renderer timeout
        // is missing proof, never a successful barrier or a verified request.
        await Task.WhenAny(window.NavigationCommitted.Task, Task.Delay(TimeSpan.FromSeconds(5))).ConfigureAwait(true);
        lock (_gate)
        {
            if (!window.NavigationCommitted.Task.IsCompletedSuccessfully || window.CommittedLoaderId is null)
                window.Failure ??= NavigationCdpStatus.Unavailable;
            window.Collecting = false;
            window.Closed = true;
            if (ReferenceEquals(_window, window)) _window = null;
        }
    }
    public void Discard(NavigationCdpWindow? window)
    {
        if (window is null) return;
        lock (_gate)
        {
            window.Collecting = false;
            if (ReferenceEquals(_window, window)) _window = null;
        }
    }

    internal string Digest(string prefix, string value) => Convert.ToHexStringLower(HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes(prefix + value)));
    // CDP instance identifiers are opaque, bounded hashes. The independent driver
    // computes the same encoding from its own events; no decision or URL is shared.
    internal static string BrowserIdentity(string kind, string id) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("nav-" + kind + "\0" + id)))[..32];
    internal string RequestIdentity(string requestId) => BrowserIdentity("request", requestId);

    private void OnMessage(CoreWebView2 core, string json, string kind)
    {
        NavigationCdpWindow? window;
        lock (_gate) window = _window;
        if (window is null || !window.Collecting || !ReferenceEquals(window.Core, core)) return;
        lock (_gate)
        {
            if (window.Overflow) return;
            if (++window.Events > MaxEvents) { window.Overflow = true; window.Documents.Clear(); window.Requested.Clear(); return; }
        }
        try { Parse(window, json, kind); }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            lock (_gate) window.Failure ??= NavigationCdpStatus.Unavailable;
        }
    }

    private void Parse(NavigationCdpWindow window, string json, string kind)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        if (kind == "committed")
        {
            var frame = root.GetProperty("frame");
            var id = frame.GetProperty("id").GetString();
            var loader = frame.GetProperty("loaderId").GetString();
            lock (_gate)
            {
                if (id == window.MainFrameId && !string.IsNullOrEmpty(loader) && loader != window.InitialLoaderId)
                {
                    if (window.CommittedLoaderId is not null && window.CommittedLoaderId != loader)
                        window.Failure ??= NavigationCdpStatus.Ambiguous;
                    window.CommittedLoaderId = loader;
                    window.NavigationCommitted.TrySetResult(true);
                }
            }
            return;
        }
        if (kind == "windowOpen")
        {
            lock (_gate) window.WindowOpenSeen = true;
            return;
        }
        if (kind == "reason")
        {
            var reason = root.TryGetProperty("reason", out var r) ? r.GetString() : null;
            var reasonFrame = root.TryGetProperty("frameId", out var f) ? f.GetString() : null;
            var reasonMethod = reason == "formSubmissionPost" ? "POST" : "GET";
            if (reason is not null && reasonFrame is not null &&
                Uri.TryCreate(root.GetProperty("url").GetString(), UriKind.Absolute, out var destination) && destination.Scheme is "http" or "https")
                lock (_gate)
                {
                    var route = Digest("navr\0", reasonMethod + "\0" + destination.AbsolutePath);
                    var origin = Digest("navo\0", destination.GetLeftPart(UriPartial.Authority).ToLowerInvariant());
                    // Every new signal replaces the pending direction, including
                    // script/reload reasons. Two unresolved directions are ambiguity.
                    if (window.PendingReasons.ContainsKey(reasonFrame)) window.Failure ??= NavigationCdpStatus.Ambiguous;
                    window.PendingReasons[reasonFrame] = new(reason, origin, route);
                    window.Requested.Add(reason + "\0" + reasonFrame + "\0" + route);
                }
            else lock (_gate) window.Failure ??= NavigationCdpStatus.Unavailable;
            return;
        }
        // requestWillBeSent: only Document requests become candidate navigation instances.
        var requestId = root.GetProperty("requestId").GetString();
        if (string.IsNullOrEmpty(requestId)) throw new FormatException();
        var type = root.TryGetProperty("type", out var t) ? t.GetString() : null;
        if (type != "Document")
        {
            lock (_gate) if (window.Documents.ContainsKey(requestId)) window.Conflict.Add(requestId);
            return;
        }
        if (root.TryGetProperty("redirectResponse", out var redirect) && redirect.ValueKind == JsonValueKind.Object) return;
        var request = root.GetProperty("request");
        var rawMethod = request.GetProperty("method").GetString() ?? "";
        var method = rawMethod is "GET" or "POST" ? rawMethod : "OTHER";
        string? originDigest = null, routeDigest = null;
        bool? sameUrl = null;
        if (Uri.TryCreate(request.GetProperty("url").GetString(), UriKind.Absolute, out var url) && url.Scheme is "http" or "https")
        {
            originDigest = Digest("navo\0", url.GetLeftPart(UriPartial.Authority).ToLowerInvariant());
            // Only method/path are claimed; query, fragment and body are neither
            // retained nor compared. The native witness rejects hash-only actions.
            routeDigest = Digest("navr\0", method + "\0" + url.AbsolutePath);
            if (window.InitialUrlDigest is not null) sameUrl = Digest("navu\0", url.AbsoluteUri) == window.InitialUrlDigest;
        }
        string? initiatorType = null, jsScript = null;
        int? jsLine = null;
        bool soleSynchronous = false;
        if (root.TryGetProperty("initiator", out var initiator) && initiator.ValueKind == JsonValueKind.Object)
        {
            initiatorType = initiator.TryGetProperty("type", out var it) ? it.GetString() : null;
            if (initiatorType == "script" && initiator.TryGetProperty("stack", out var stack) && stack.ValueKind == JsonValueKind.Object &&
                stack.TryGetProperty("callFrames", out var frames) && frames.ValueKind == JsonValueKind.Array && frames.GetArrayLength() == 1 &&
                !stack.TryGetProperty("parent", out _) && !stack.TryGetProperty("parentId", out _))
            {
                var first = frames[0];
                jsScript = first.TryGetProperty("scriptId", out var script) ? script.GetString() : null;
                jsLine = first.TryGetProperty("lineNumber", out var line) && line.TryGetInt32(out var number) ? number : null;
                soleSynchronous = jsScript is not null && jsLine is >= 0;
            }
        }
        var frameId = root.TryGetProperty("frameId", out var fid) ? fid.GetString() : null;
        var loaderId = root.TryGetProperty("loaderId", out var requestLoader) ? requestLoader.GetString() : null;
        var item = new NavigationDirection(requestId, frameId, method, type, initiatorType, originDigest, routeDigest, null, loaderId)
            { Script = jsScript, Line = jsLine, SoleSynchronousFrame = soleSynchronous, SameUrl = sameUrl };
        lock (_gate)
        {
            if (window.Documents.TryGetValue(requestId, out var existing))
            {
                if (existing != (item with { Reason = existing.Reason })) window.Conflict.Add(requestId);
                return;
            }
            if (frameId is not null && window.PendingReasons.Remove(frameId, out var signal) &&
                signal.OriginDigest == originDigest && signal.RouteDigest == routeDigest)
                item = item with { Reason = signal.Reason };
            window.Documents[requestId] = item;
        }
    }

    public NavigationCdpEvidence Evaluate(NavigationCdpWindow? window, NavigationCausalityEvidence? navigation)
    {
        if (navigation is null) return NavigationCdpEvidence.Unavailable(NavigationCdpStatus.ClaimRequired);
        if (navigation.State != "CONFIRMED") return NavigationCdpEvidence.Unavailable(NavigationCdpStatus.ClaimRequired);
        if (navigation.Facts.Count == 0)
            return new NavigationCdpEvidence("UNVERIFIED", NavigationCdpStatus.NoFact, navigation.InteractionId, navigation.DocumentGeneration, window?.Events ?? 0, []);
        if (window is not null)
        {
            lock (_gate)
            {
                window.Collecting = false;
            }
        }
        Dictionary<string, NavigationDirection> documents;
        HashSet<string> conflicted, requested;
        bool windowOpen, overflow, superseded;
        string? failure, mainFrame, origin;
        lock (_gate)
        {
            documents = window is null ? [] : new Dictionary<string, NavigationDirection>(window.Documents, StringComparer.Ordinal);
            conflicted = window is null ? [] : new HashSet<string>(window.Conflict, StringComparer.Ordinal);
            requested = window is null ? [] : new HashSet<string>(window.Requested, StringComparer.Ordinal);
            windowOpen = window?.WindowOpenSeen ?? false;
            overflow = window?.Overflow ?? false;
            superseded = window?.Superseded ?? false;
            failure = window?.Failure ?? _failure;
            mainFrame = window?.MainFrameId;
            origin = window?.OriginDigest;
        }
        var reasonAvailable = window is { Closed: true, InitialLoaderId: not null, CommittedLoaderId: not null } && failure is null && !overflow && !superseded && mainFrame is not null;
        var results = new List<NavigationCdpVerification>();
        foreach (var fact in navigation.Facts)
        {
            if (fact.Status != NavigationStatus.Confirmed || fact.Method is null || fact.Path is null)
            {
                results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.ClaimRequired, null));
                continue;
            }
            // formSubmission + initiator=other also occur for submit() and
            // requestSubmit(). They prove the request, not its trusted UI cause.
            // A sealed A2 submit plus the authenticated native gesture/default
            // witness is required as well. Legacy or supplied grammar claims
            // have no NativeRoot and remain withheld, including in BindBrowser.
            if (fact.Kind == "FORM_NATIVE" && !navigation.HasNativeRoot(fact))
            { results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.NativeRootRequired, null)); continue; }
            if (conflicted.Count != 0 || failure == NavigationCdpStatus.Ambiguous)
            { results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.Ambiguous, null)); continue; }
            if (!reasonAvailable) { results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.Unavailable, null)); continue; }
            if (windowOpen) { results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.WindowOpen, null)); continue; }
            var expectedReasons = fact.Kind == "JS_LOCATION" ? new[] { "scriptInitiated" } : fact.Kind == "LINK_NAV" ? new[] { "anchorClick" }
                : fact.Method == "POST" ? new[] { "formSubmissionPost" } : new[] { "formSubmissionGet" };
            var routeDigest = Digest("navr\0", fact.Method + "\0" + fact.Path);
            var reasonMatch = expectedReasons.Any(reason => requested.Contains(reason + "\0" + mainFrame + "\0" + routeDigest));
            var candidates = documents.Values.Where(item => item.FrameId == mainFrame &&
                item.LoaderId == window!.CommittedLoaderId && item.LoaderId != window.InitialLoaderId && item.Method == fact.Method && item.RouteDigest is not null && item.RouteDigest == routeDigest && item.OriginDigest == origin && item.Type == "Document").ToArray();
            if (!reasonMatch) { results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.Reason, null)); continue; }
            if (candidates.Length == 0) { results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.NotObserved, null)); continue; }
            if (candidates.Length > 1) { results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.Ambiguous, null)); continue; }
            var candidate = candidates[0];
            if (fact.Kind == "JS_LOCATION")
            {
                var site = fact.JsSite;
                if (site is null || fact.Method != "GET" || fact.Path != site.Path || candidate.SameUrl != false ||
                    candidate.InitiatorType != "script" || !candidate.SoleSynchronousFrame ||
                    candidate.Script != site.Script || candidate.Line < site.FirstLine || candidate.Line > site.LastLine)
                { results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.Initiator, null)); continue; }
            }
            else if (candidate.InitiatorType != "other")
            { results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.Initiator, null)); continue; }
            if (!expectedReasons.Contains(candidate.Reason, StringComparer.Ordinal))
            { results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.Reason, null)); continue; }
            results.Add(new NavigationCdpVerification(fact.FactId, NavigationCdpStatus.Verified, RequestIdentity(candidate.RequestId),
                BrowserIdentity("frame", candidate.FrameId!), BrowserIdentity("loader", candidate.LoaderId!),
                fact.Kind == "JS_LOCATION" ? BrowserIdentity("script", candidate.Script!) : null));
        }
        var verified = results.Any(item => item.Status == NavigationCdpStatus.Verified);
        return new NavigationCdpEvidence(verified ? "VERIFIED" : "UNVERIFIED",
            results.FirstOrDefault(item => item.Status != NavigationCdpStatus.Verified)?.Status ?? NavigationCdpStatus.Verified,
            navigation.InteractionId, navigation.DocumentGeneration, window?.Events ?? 0, results);
    }

    internal string IdentityForTest(string requestId) => RequestIdentity(requestId);
}
