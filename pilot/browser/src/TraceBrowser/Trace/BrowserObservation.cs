using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

internal sealed record ObservedRequest(string Method, string Path)
{
    internal string Context { get; init; } = "";
    internal bool FormOwnerObserved { get; init; }
}
internal sealed record BrowserClick(string Page, string Selector, string Event, long Started, bool UiObserved, Uri Origin)
{
    internal bool SamePageGetForm { get; init; }
}

// In-memory only. WebView2 request-start events: never access Content or Headers.
internal sealed class BrowserObservation
{
    private sealed record Entry(long Started, string Origin, ObservedRequest Request);
    private sealed record FormNavigation(long Started, long ClickStarted, string Origin, string Method, string Path, bool Scheduled)
    {
        internal bool OwnerObserved { get; set; }
    }
    private readonly List<Entry> _recent = new();
    private readonly List<FormNavigation> _forms = new();
    private string? _mainFrame;
    private long? _lastClickStarted;
    private BrowserClick? _samePageGetClick;
    private long _overflowUntil;
    private static string Origin(Uri uri) => uri.Scheme + "://" + uri.IdnHost + ":" + uri.Port;
    internal string Key { get; } = Guid.NewGuid().ToString("N");
    private string FormCheckName { get; } = "__traceForm_" + Guid.NewGuid().ToString("N");
    internal string Script => CaptureScript.ConfidenceScript.Replace("__TRACE_OBSERVATION_KEY__", Key, StringComparison.Ordinal)
        .Replace("__TRACE_FORM_CHECK__", FormCheckName, StringComparison.Ordinal);

    internal async Task AttachAsync(CoreWebView2 core, Action<string>? diagnostics = null)
    {
        core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += (_, args) =>
        {
            // Native resource context includes form submissions and document navigations.
            Record(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), args.Request.Method, args.Request.Uri, args.ResourceContext.ToString());
        };
        // This browser event precedes navigation and contains no headers/body.
        // Evaluating inside a deferred WebResourceRequested event deadlocks in WebView2.
        async Task ObserveNavigation(string raw, bool scheduled)
        {
            try
            {
                using var navigation = JsonDocument.Parse(raw);
                var message = navigation.RootElement;
                if (_mainFrame is null || message.GetProperty("frameId").GetString() != _mainFrame ||
                    !scheduled && message.GetProperty("disposition").GetString() != "currentTab") return;
                var method = message.GetProperty("reason").GetString() switch {
                    "formSubmissionGet" => "GET", "formSubmissionPost" => "POST", _ => null };
                if (method is null || _lastClickStarted is not {} clickStarted) return;
                var entry = AddFormNavigation(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),clickStarted,method,message.GetProperty("url").GetString()!,scheduled);
                if (entry is null) return;
                var check = "window[" + JsonSerializer.Serialize(FormCheckName) + "]?.(" +
                    JsonSerializer.Serialize(entry.Method) + "," + JsonSerializer.Serialize(entry.Path) + "," + clickStarted + ") === true";
                var result = await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate",
                    JsonSerializer.Serialize(new {expression=check,returnByValue=true})).WaitAsync(TimeSpan.FromSeconds(1));
                using var json = JsonDocument.Parse(result);
                entry.OwnerObserved |= json.RootElement.TryGetProperty("result",out var value) &&
                    value.TryGetProperty("value",out var boolean) && boolean.ValueKind == JsonValueKind.True;
                diagnostics?.Invoke((scheduled ? "FORM_SCHEDULED_MATCH=" : "FORM_REQUESTED_MATCH=") + (entry.OwnerObserved ? 1 : 0));
            }
            catch (Exception e) when (e is InvalidOperationException or JsonException or KeyNotFoundException or TimeoutException or System.Runtime.InteropServices.COMException)
            { diagnostics?.Invoke("FORM_CHECK_FAILED=" + e.GetType().Name); /* Missing DOM stays unverified. */ }
        }
        core.GetDevToolsProtocolEventReceiver("Page.frameScheduledNavigation").DevToolsProtocolEventReceived += async (_,args) => await ObserveNavigation(args.ParameterObjectAsJson,true);
        core.GetDevToolsProtocolEventReceiver("Page.frameRequestedNavigation").DevToolsProtocolEventReceived += async (_,args) => await ObserveNavigation(args.ParameterObjectAsJson,false);
        try
        {
            await core.CallDevToolsProtocolMethodAsync("Page.enable","{}");
            using var tree = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree","{}"));
            _mainFrame = tree.RootElement.GetProperty("frameTree").GetProperty("frame").GetProperty("id").GetString();
        }
        catch (Exception e) when (e is InvalidOperationException or JsonException or KeyNotFoundException or System.Runtime.InteropServices.COMException)
        { _mainFrame = null; diagnostics?.Invoke("FORM_CHECK_FAILED=" + e.GetType().Name); }
    }

    private FormNavigation? AddFormNavigation(long started, long clickStarted, string method, string url, bool scheduled)
    {
        _forms.RemoveAll(e => e.Started < started - 5000);
        if (method is not ("GET" or "POST") || !Uri.TryCreate(url,UriKind.Absolute,out var uri) ||
            uri.Scheme is not ("http" or "https") || uri.AbsolutePath.Length > 1024) return null;
        if (_forms.Count >= 1000) { _overflowUntil = started + 5000; return null; }
        var entry = new FormNavigation(started,clickStarted,Origin(uri),method,uri.AbsolutePath,scheduled);
        // Same-page GET can replace its DOM before the host's RPC runs. The click
        // already measured owner + GET + action==page as a single boolean; the
        // browser's form-navigation event and native request independently bind it.
        entry.OwnerObserved = method == "GET" && _samePageGetClick is {} click && click.Started == clickStarted &&
            click.Page == uri.AbsolutePath && Origin(click.Origin) == Origin(uri);
        _forms.Add(entry); return entry;
    }

    internal void RecordFormNavigation(long started, long clickStarted, string method, string url, bool ownerObserved, bool scheduled = false)
    {
        var entry = AddFormNavigation(started,clickStarted,method,url,scheduled);
        if (entry is not null) entry.OwnerObserved |= ownerObserved;
    }

    private bool HasFormOwner(Entry request, long clickStarted)
    {
        if (request.Request.Context != "Document") return false;
        // CDP and WebView2 callbacks can arrive in either order; the authenticated
        // click identity and the single native request remain the joining authority.
        var candidates = _forms.Where(f => f.ClickStarted == clickStarted && f.Started < clickStarted + 2000 && Math.Abs(f.Started - request.Started) < 2000 &&
            f.Origin == request.Origin && f.Method == request.Request.Method && f.Path == request.Request.Path).ToArray();
        // One scheduled + one requested notification describes one navigation;
        // repeated notifications of either type remain ambiguous. A false sample
        // after document replacement does not erase an earlier live observation.
        return candidates.Count(f => f.Scheduled) <= 1 && candidates.Count(f => !f.Scheduled) <= 1 &&
            candidates.Any(f => f.OwnerObserved);
    }

    internal void Record(long started, string method, string url, string context)
        => RecordEntry(started, method, url, context);

    private Entry? RecordEntry(long started, string method, string url, string context)
    {
        _recent.RemoveAll(e => e.Started < started - 5000);
        if (context is not ("XmlHttpRequest" or "Fetch" or "Document") ||
            !Regex.IsMatch(method, "^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$") ||
            !Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")) return null;
        var path = uri.AbsolutePath;
        if (path.Length > 1024 || Regex.IsMatch(path, @"\.(?:js|mjs|css|png|jpe?g|gif|svg|ico|woff2?|ttf|map|webp|avif|wasm)$", RegexOptions.IgnoreCase)) return null;
        if (_recent.Count >= 1000) { _overflowUntil = started + 5000; return null; }
        var entry = new Entry(started, Origin(uri), new(method, path) { Context = context });
        _recent.Add(entry);
        return entry;
    }

    internal IReadOnlyList<ObservedRequest> Requests(long started, Uri page)
    {
        if (_overflowUntil >= started) return new[] { new ObservedRequest("GET", "/"), new ObservedRequest("GET", "/") };
        return _recent.Where(e => e.Started >= started && e.Started < started + 2000 &&
            e.Origin == Origin(page)).Select(e => e.Request with { FormOwnerObserved = HasFormOwner(e,started) }).Take(2).ToArray();
    }

    internal bool Authenticates(JsonElement message) => message.TryGetProperty("key", out var key) && key.GetString() == Key;

    internal BrowserClick? ReadClick(JsonElement message, string source)
    {
        try
        {
            if (!Authenticates(message)) return null;
            var page = message.GetProperty("page").GetString();
            var selector = message.GetProperty("selector").GetString();
            var eventName = message.GetProperty("event").GetString();
            var started = message.GetProperty("started").GetInt64();
            if (page is null || selector is null || page.Length > 1024 || selector.Length > 512 ||
                !Uri.TryCreate(source, UriKind.Absolute, out var origin) || origin.AbsolutePath != page ||
                origin.Scheme is not ("http" or "https") || eventName is not ("click" or "change" or "submit" or "dblclick") ||
                Math.Abs((double)DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - started) > 2000) return null;
            var observed = eventName == "click" && message.GetProperty("observed").GetBoolean();
            var click = new BrowserClick(page,selector,eventName,started,observed,origin) {
                SamePageGetForm = observed && message.TryGetProperty("samePageGetForm",out var samePage) && samePage.ValueKind == JsonValueKind.True };
            if (eventName == "click") { _lastClickStarted = observed ? started : null; _samePageGetClick = click.SamePageGetForm ? click : null; }
            return click;
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException or KeyNotFoundException or FormatException or OverflowException) { return null; }
    }

    private static bool RouteSupported(ConfidenceLink link) => link.Method is not null && link.Route is not null && link.Route.StartsWith('/') &&
        !link.Reasons.Split(", ").Any(r => r is "ROUTE_UNRESOLVED" or "ROUTE_CONSTRAINT_UNVERIFIED") &&
        link.Route.Split('/').All(part => !part.Contains('{') || Regex.IsMatch(part, @"^\{[a-zA-Z_]\w*(?::(int|long|guid|alpha))?\}$"));

    internal static bool RouteMatches(ConfidenceLink link, ObservedRequest request)
    {
        if (!RouteSupported(link) || link.Method != request.Method || request.Path.Contains('?') || request.Path.Contains('#')) return false;
        var template = link.Route!.TrimEnd('/').Split('/');
        var actual = request.Path.TrimEnd('/').Split('/');
        if (template.Length != actual.Length) return false;
        for (var i = 0; i < template.Length; i++)
        {
            var part = template[i];
            if (!part.Contains('{')) { if (!part.Equals(actual[i], StringComparison.OrdinalIgnoreCase)) return false; continue; }
            var parameter = Regex.Match(part, @"^\{[a-zA-Z_]\w*(?::(int|long|guid|alpha))?\}$");
            if (!parameter.Success || actual[i].Length == 0 || actual[i].Contains('%') || actual[i].Contains('\\')) return false;
            var valid = parameter.Groups[1].Value switch
            {
                "int" => int.TryParse(actual[i], out _), "long" => long.TryParse(actual[i], out _),
                "guid" => Guid.TryParseExact(actual[i], "D", out _),
                "alpha" => Regex.IsMatch(actual[i], "^[a-zA-Z]+$"),
                _ => Regex.IsMatch(actual[i], "^[a-zA-Z0-9_-]+$")
            };
            if (!valid) return false;
        }
        return true;
    }

    internal static ConfidenceView Apply(ConfidenceView source, bool uiObserved, IReadOnlyList<ObservedRequest> requests)
    {
        // Invalid, stale, page-mismatched and ambiguous results cannot be repaired.
        // Legitimate unresolved static links remain in place; they do not erase a live UI observation.
        if (source.Links.Any(l => l.Reasons.Split(", ").Any(r =>
            r.StartsWith("TRACE_MAP_", StringComparison.Ordinal) || r == "SAYFA_ESLESMEDI"))) return source;
        var links = source.Links.Select(l => l.Kind == "UI" && uiObserved ? l with {
            Confidence = Math.Max(l.Confidence, .95), Reasons = l.Reasons + ", OBSERVED_IN_BROWSER",
            Location = l.Location is "—:—" or "—" ? "tarayicida gozlendi — kaynak konumu: derlenmis bilesen / bilinmiyor" : l.Location
        } : l).ToList();
        if (source.Confidence < source.Links.Min(l => l.Confidence))
            links.Add(new("UNRESOLVED", "—", "—", source.Confidence, "STATIC_CHAIN_LIMIT"));
        if (requests.Count > 1)
            links[0] = links[0] with { Reasons = links[0].Reasons + ", OBSERVED_REQUEST_AMBIGUOUS" };
        else if (requests.Count == 1)
        {
            var request = requests[0];
            var endpoints = links.Where(l => l.Kind == "ENDPOINT").ToArray();
            var actions = links.Where(l => l.Kind == "WEB_ACTION").ToArray();
            if (endpoints.Length > 0)
            {
                // Route-less DLL metadata says nothing about the request route. It stays static.
                // Partial/unsupported route metadata still blocks a match claim.
                var routes = endpoints.Concat(actions.Where(l => l.Method is not null || l.Route is not null)).ToArray();
                // Missing route metadata is an unknown, never a claimed mismatch or match.
                if (routes.All(RouteSupported))
                {
                    var matches = routes.All(l => RouteMatches(l, request));
                    if (matches)
                        for (var i = 0; i < links.Count; i++)
                        {
                            var reasons = links[i].Reasons.Split(", ");
                            if (uiObserved && request.Context == "Document" && request.FormOwnerObserved &&
                                links.Any(l => l.Kind == "UI" && l.Reasons.Split(", ").Contains("OBSERVED_IN_BROWSER")) &&
                                links[i].Kind == "FORM" && reasons.Any(IsFormOwnerLimit) && reasons.All(IsFormOwnerLimit))
                                links[i] = links[i] with { Confidence = Math.Max(links[i].Confidence, .95),
                                    Reasons = "OBSERVED_FORM_SUBMIT_RESOLVES_OWNER" };
                            if (uiObserved && links.Any(l => l.Kind == "UI" && l.Reasons.Split(", ").Contains("OBSERVED_IN_BROWSER")) &&
                                IsComponentComposition(links[i]))
                                links[i] = links[i] with { Confidence = Math.Max(links[i].Confidence, .90),
                                    Reasons = links[i].Reasons + ", OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION" };
                            // Only these four ACTION limits are resolved by the observed route.
                            // Unknown or additional reasons keep their original ceiling.
                            if (links[i].Kind == "ACTION" && (links[i].Confidence == .65 || links[i].Confidence == 0) &&
                                reasons.Any(r => r is "TAG_HELPER_OUTPUT_MAY_REWRITE" or "TAG_HELPER_ACTION_ATTRIBUTE_BOUND" or
                                    "ANCHOR_TAGHELPER_UNVERIFIED" or "FORM_SUBMIT_TAGHELPER_UNVERIFIED") && reasons.All(r => r is
                                "TAG_HELPER_OUTPUT_MAY_REWRITE" or "TAG_HELPER_ACTION_ATTRIBUTE_BOUND" or
                                "ANCHOR_TAGHELPER_UNVERIFIED" or "FORM_SUBMIT_TAGHELPER_UNVERIFIED" or
                                "ANCHOR_NAVIGATION" or "NATIVE_FORM_SUBMIT" or "ANCHOR_NAVIGATION_TAG_HELPER" or "NATIVE_FORM_SUBMIT_TAG_HELPER" or
                                "HTTP_CALL_EXPRESSION" or "LOCATION_ASSIGNMENT" or "SCRIPT_FORM_SUBMIT"))
                                links[i] = links[i] with { Confidence = Math.Max(links[i].Confidence, .95),
                                    Reasons = "OBSERVED_REQUEST_RESOLVES_ACTION" };
                        }
                    for (var i = 0; i < links.Count; i++)
                        if (endpoints.Contains(links[i])) links[i] = links[i] with {
                            Confidence = matches ? Math.Max(links[i].Confidence, .95) : Math.Min(links[i].Confidence, .50),
                            Reasons = links[i].Reasons + (matches ? ", OBSERVED_REQUEST" : ", OBSERVED_REQUEST_MISMATCH"),
                            Symbol = request.Method + " " + request.Path
                        };
                }
            }
            else
            {
                var complete = source.Continuations.All(t => t.Count > 0 && RouteSupported(t[0]));
                var tails = complete ? source.Continuations.Where(t => RouteMatches(t[0], request)).ToArray() : Array.Empty<IReadOnlyList<ConfidenceLink>>();
                var mismatch = actions.Any(l => RouteSupported(l) && !RouteMatches(l, request));
                var bridge = new ConfidenceLink("ENDPOINT (gozlendi)", "—", request.Method + " " + request.Path, mismatch ? .50 : tails.Length == 1 ? .89 : .65,
                    mismatch ? "OBSERVED_REQUEST_MISMATCH" : tails.Length == 1 ? "OBSERVED_REQUEST, JOINED_BY_OBSERVED_ROUTE" : "OBSERVED_REQUEST", request.Method, request.Path);
                if (actions.Length > 0) links.Insert(links.FindIndex(l => l.Kind == "WEB_ACTION"), bridge);
                else { links.Add(bridge); if (!mismatch && tails.Length == 1) links.AddRange(tails[0]); }
            }
        }
        return new(links, links.Min(l => l.Confidence)) { Continuations = source.Continuations };
    }

    private static bool IsFormOwnerLimit(string reason) => reason is
        "FORM_OWNER_CONFIDENCE_CAPPED" or "FORM_OWNER_SYNTAX" or "FORM_SUBMIT_TAGHELPER_UNVERIFIED";

    private static bool IsComponentComposition(ConfidenceLink link)
    {
        var reasons = link.Reasons.Split(", ");
        // Metadata absence alone is insufficient: this must identify a UI component,
        // and no independent route/service/data ceiling may be hidden by the repair.
        return link.Kind == "UNRESOLVED" &&
            Regex.IsMatch(link.Symbol, @"ViewComponents?\b|TagHelpers?\b|(?:^|[.!/\\ ])partial(?:[ /\\.:]|$)", RegexOptions.IgnoreCase) &&
            reasons.Any(r => r is "DLL_BODY_UNAVAILABLE" or "DLL_COMPONENT_BODY_UNAVAILABLE" or "COMPOSITION_UNRESOLVED") &&
            reasons.All(r => r is "DLL_METADATA" or "DLL_BODY_UNAVAILABLE" or "DLL_COMPONENT_BODY_UNAVAILABLE" or
                "COMPOSITION_UNRESOLVED" or "SOURCE_LINE_UNAVAILABLE");
    }
}
