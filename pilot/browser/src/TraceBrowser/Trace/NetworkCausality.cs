using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

internal static class NetworkStatus
{
    public const string Confirmed = "NETWORK_CAUSALITY_CONFIRMED";
    public const string NoObservedOperation = "UNVERIFIED_NETWORK_ASYNC_CAUSALITY";
    public const string Interaction = "UNVERIFIED_NETWORK_INTERACTION_REQUIRED";
    public const string Callsite = "UNVERIFIED_NETWORK_CALLSITE_REQUIRED";
    public const string Operation = "UNVERIFIED_NETWORK_OPERATION_REQUIRED";
    public const string Receipt = "UNVERIFIED_NETWORK_RECEIPT";
    public const string Gap = "UNVERIFIED_NETWORK_STREAM_GAP";
    public const string Generation = "UNVERIFIED_NETWORK_DOCUMENT_GENERATION";
    public const string Limit = "UNVERIFIED_NETWORK_EVIDENCE_LIMIT";
    public const string Route = "UNVERIFIED_NETWORK_ROUTE_DYNAMIC";
    public const string NotStarted = "UNVERIFIED_NETWORK_REQUEST_NOT_STARTED";
    public const string Unsupported = "UNVERIFIED_NETWORK_API_UNSUPPORTED";
    public const string SourceAuthority = "UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8";
}

internal sealed record NetworkCallsite(string Id, string Repository, string Path, string FileSha256, string ServedSha256,
    string UrlPath, string Support, string? Detail, string? Method, string? Route, int Line, int Column);

/// <summary>Whole snapshot-bound static fetch set. No runtime URL is accepted here.</summary>
internal sealed class NetworkCausalitySet
{
    private static readonly Regex Hex64 = new("^[a-f0-9]{64}$", RegexOptions.CultureInvariant);
    private static readonly Regex SafeRoute = new("^/(?:[A-Za-z][A-Za-z_-]{0,63})(?:/[A-Za-z][A-Za-z_-]{0,63})*$", RegexOptions.CultureInvariant);
    public const string Schema = "trace.pilot.network-causality/1";
    public string State { get; private init; } = "UNAVAILABLE";
    public string? Reason { get; private init; }
    public string? SnapshotSha256 { get; private init; }
    public string? SetSha256 { get; private init; }
    public IReadOnlyList<NetworkCallsite> Callsites { get; private init; } = [];
    public bool IsReady => State == "READY";

    public static NetworkCausalitySet Unavailable(string reason) => new() { Reason = reason };

    public static NetworkCausalitySet Parse(JsonElement root, string? expectedSnapshotSha256)
    {
        try
        {
            if (root.ValueKind != JsonValueKind.Object || root.GetProperty("schemaVersion").GetString() != Schema)
                return Unavailable("NETWORK_CAUSALITY_SET_MALFORMED");
            if (root.GetProperty("state").GetString() != "READY")
                return Unavailable(root.TryGetProperty("reason", out var reason) ? reason.GetString() ?? NetworkStatus.Receipt : NetworkStatus.Receipt);
            var set = root.GetProperty("set");
            var raw = set.GetRawText();
            var claimed = root.GetProperty("setSha256").GetString();
            var actual = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw))).ToLowerInvariant();
            if (claimed is null || !Hex64.IsMatch(claimed) || claimed != actual) return Unavailable("NETWORK_CAUSALITY_HASH_MISMATCH");
            if (set.GetProperty("grammarVersion").GetString() != "trace.a6.direct-fetch-grammar/1" ||
                set.GetProperty("analyzerVersion").GetString() != "trace.a6.fetch-callsite-analyzer/1")
                return Unavailable("NETWORK_CAUSALITY_SET_MALFORMED");
            var snapshot = set.GetProperty("snapshotSha256").GetString();
            if (snapshot is null || snapshot != expectedSnapshotSha256 || !Hex64.IsMatch(snapshot))
                return Unavailable("NETWORK_CAUSALITY_SNAPSHOT_MISMATCH");
            var files = set.GetProperty("files");
            var sites = set.GetProperty("callsites");
            if (files.ValueKind != JsonValueKind.Array || sites.ValueKind != JsonValueKind.Array || files.GetArrayLength() > 20000 ||
                sites.GetArrayLength() > 100000) return Unavailable(NetworkStatus.Limit);
            var byFile = new Dictionary<string, (string Sha, string Served, string? Url, bool Clean)>(StringComparer.Ordinal);
            foreach (var file in files.EnumerateArray())
            {
                var repo = file.GetProperty("repoId").GetString() ?? "";
                var path = file.GetProperty("file").GetString() ?? "";
                var sha = file.GetProperty("fileSha256").GetString() ?? "";
                var served = file.GetProperty("servedSha256").GetString() ?? "";
                var url = file.GetProperty("urlPath").ValueKind == JsonValueKind.Null ? null : file.GetProperty("urlPath").GetString();
                var flags = file.GetProperty("flags");
                if (!Hex64.IsMatch(sha) || !Hex64.IsMatch(served) || flags.ValueKind != JsonValueKind.Array ||
                    !byFile.TryAdd(repo + "\0" + path, (sha, served, url, flags.GetArrayLength() == 0)))
                    return Unavailable("NETWORK_CAUSALITY_FILE_MALFORMED");
            }
            var parsed = new List<NetworkCallsite>();
            string? previous = null;
            foreach (var site in sites.EnumerateArray())
            {
                var id = site.GetProperty("callsiteId").GetString() ?? "";
                var repo = site.GetProperty("repoId").GetString() ?? "";
                var path = site.GetProperty("file").GetString() ?? "";
                var sha = site.GetProperty("fileSha256").GetString() ?? "";
                var support = site.GetProperty("support").GetString() ?? "";
                var detail = site.GetProperty("detail").ValueKind == JsonValueKind.Null ? null : site.GetProperty("detail").GetString();
                var method = site.GetProperty("method").ValueKind == JsonValueKind.Null ? null : site.GetProperty("method").GetString();
                var route = site.GetProperty("path").ValueKind == JsonValueKind.Null ? null : site.GetProperty("path").GetString();
                var at = site.GetProperty("breakAt");
                var line = at.GetProperty("line").GetInt32();
                var column = at.GetProperty("column").GetInt32();
                if (!Hex64.IsMatch(id) || (previous is not null && string.CompareOrdinal(previous, id) >= 0) ||
                    !byFile.TryGetValue(repo + "\0" + path, out var file) || file.Sha != sha || line < 1 || column < 0 ||
                    site.GetProperty("api").GetString() != "FETCH") return Unavailable("NETWORK_CAUSALITY_CALLSITE_MALFORMED");
                if (support == "SUPPORTED")
                {
                    if (!file.Clean || file.Url is null || detail is not null || method is not ("GET" or "POST") ||
                        route is null || !SafeRoute.IsMatch(route)) return Unavailable("NETWORK_CAUSALITY_CALLSITE_MALFORMED");
                }
                else if (support is not (NetworkStatus.Callsite or NetworkStatus.Route) || detail is null || method is not null || route is not null)
                    return Unavailable("NETWORK_CAUSALITY_CALLSITE_MALFORMED");
                if (file.Url is not null) parsed.Add(new NetworkCallsite(id, repo, path, sha, file.Served, file.Url, support, detail, method, route, line, column));
                previous = id;
            }
            return new NetworkCausalitySet { State = "READY", SnapshotSha256 = snapshot, SetSha256 = claimed, Callsites = parsed };
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or FormatException or KeyNotFoundException or ArgumentOutOfRangeException)
        {
            return Unavailable("NETWORK_CAUSALITY_SET_MALFORMED");
        }
    }
}

/// <summary>Host-owned V8 breakpoints bind a static site to the next fetch wrapper invocation.</summary>
internal sealed class NetworkCausalityRegistry
{
    internal sealed class Registration
    {
        public required string Token { get; init; }
        public required NetworkCallsite Site { get; init; }
        public string? BreakpointId { get; set; }
        public int Resolutions { get; set; }
        public string? Taint { get; set; }
        public string Condition => "window.top===window&&typeof window.__traceEventRegistryV2===\"object\"&&window.__traceEventRegistryV2.a6Site(\"" + Token + "\",()=>fetch)";
        public string UrlRegex => "^[^?#]*/" + Regex.Escape(Site.UrlPath) + "(?:[?#].*)?$";
    }

    private readonly object _gate = new();
    private readonly Dictionary<string, Registration> _tokens = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Registration> _breakpoints = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _scripts = new(StringComparer.Ordinal);
    private CoreWebView2? _core;
    public NetworkCausalitySet? Set { get; private set; }
    public string State { get; private set; } = "UNREGISTERED";
    public string? Reason { get; private set; } = "NETWORK_CALLSITES_NOT_REGISTERED";

    internal IReadOnlyList<Registration> Prepare(NetworkCausalitySet set)
    {
        lock (_gate)
        {
            _tokens.Clear(); _breakpoints.Clear(); Set = set;
            var sites = set.Callsites.Where(item => item.Support == "SUPPORTED").ToArray();
            if (sites.Length > 5000) { State = "PARTIAL"; Reason = "NETWORK_BREAKPOINT_LIMIT"; return []; }
            var registrations = sites.Select(site => new Registration { Token = HostCapability.RandomHex(16), Site = site }).ToArray();
            foreach (var item in registrations) _tokens[item.Token] = item;
            State = "READY"; Reason = null;
            return registrations;
        }
    }

    internal void ScriptParsed(string script, string url, string hash)
    {
        if (url.Length == 0) return;
        lock (_gate) { if (_scripts.Count < 200000) _scripts[script] = hash; else Invalidate("NETWORK_SCRIPT_LIMIT"); }
    }

    internal void Bind(Registration item, string breakpoint, IEnumerable<(string Script, int Line, int Column)> locations)
    {
        lock (_gate)
        {
            item.BreakpointId = breakpoint; _breakpoints[breakpoint] = item;
            foreach (var location in locations) Resolve(item, location.Script, location.Line, location.Column);
        }
    }

    internal void ResolveBreakpoint(string breakpoint, string script, int line, int column)
    {
        lock (_gate) { if (_breakpoints.TryGetValue(breakpoint, out var item)) Resolve(item, script, line, column); }
    }

    private void Resolve(Registration item, string script, int line, int column)
    {
        item.Resolutions++;
        if (!_scripts.TryGetValue(script, out var hash)) item.Taint ??= "NETWORK_SCRIPT_HASH_UNKNOWN";
        else if (hash != item.Site.ServedSha256) item.Taint ??= "NETWORK_SCRIPT_CONTENT_MISMATCH";
        if (line + 1 != item.Site.Line || column != item.Site.Column) item.Taint ??= "NETWORK_BREAK_LOCATION_MISMATCH";
    }

    public async Task<string> RegisterAsync(CoreWebView2 core, NetworkCausalitySet set)
    {
        if (!set.IsReady) { Invalidate("NETWORK_CALLSITE_SET_" + set.State); return State; }
        try
        {
            if (_core is null)
            {
                _core = core;
                core.GetDevToolsProtocolEventReceiver("Debugger.scriptParsed").DevToolsProtocolEventReceived += (_, args) => OnScriptParsed(args.ParameterObjectAsJson);
                core.GetDevToolsProtocolEventReceiver("Debugger.breakpointResolved").DevToolsProtocolEventReceived += (_, args) => OnResolved(args.ParameterObjectAsJson);
            }
            else if (!ReferenceEquals(_core, core)) { Invalidate("NETWORK_REGISTRY_WEBVIEW_MISMATCH"); return State; }
            await core.CallDevToolsProtocolMethodAsync("Debugger.enable", "{}").ConfigureAwait(true);
            List<string> old;
            lock (_gate) old = [.. _breakpoints.Keys];
            foreach (var id in old) try { await core.CallDevToolsProtocolMethodAsync("Debugger.removeBreakpoint", JsonSerializer.Serialize(new { breakpointId = id })).ConfigureAwait(true); } catch { }
            foreach (var item in Prepare(set))
            {
                try
                {
                    var request = JsonSerializer.Serialize(new { lineNumber = item.Site.Line - 1, columnNumber = item.Site.Column,
                        urlRegex = item.UrlRegex, condition = item.Condition });
                    var raw = await core.CallDevToolsProtocolMethodAsync("Debugger.setBreakpointByUrl", request).ConfigureAwait(true);
                    using var doc = JsonDocument.Parse(raw);
                    var root = doc.RootElement;
                    Bind(item, root.GetProperty("breakpointId").GetString() ?? "", root.GetProperty("locations").EnumerateArray()
                        .Select(location => (location.GetProperty("scriptId").GetString() ?? "", location.GetProperty("lineNumber").GetInt32(),
                            location.GetProperty("columnNumber").GetInt32())).ToArray());
                }
                catch { item.Taint ??= "NETWORK_BREAKPOINT_REFUSED"; }
            }
            return State;
        }
        catch { Invalidate("NETWORK_DEBUGGER_UNAVAILABLE"); return State; }
    }

    public async Task ClearAsync(string reason)
    {
        List<string> ids;
        lock (_gate) ids = [.. _breakpoints.Keys];
        Invalidate(reason);
        if (_core is null) return;
        foreach (var id in ids) try { await _core.CallDevToolsProtocolMethodAsync("Debugger.removeBreakpoint", JsonSerializer.Serialize(new { breakpointId = id })).ConfigureAwait(true); } catch { }
    }

    public void Invalidate(string reason)
    {
        lock (_gate) { State = "UNAVAILABLE"; Reason = reason; foreach (var item in _tokens.Values) item.Taint ??= reason; }
    }

    public async Task<bool> BarrierAsync()
    {
        if (_core is null) return false;
        try { await _core.CallDevToolsProtocolMethodAsync("Debugger.setPauseOnExceptions", "{\"state\":\"none\"}").ConfigureAwait(true); return true; }
        catch { return false; }
    }

    internal IReadOnlyDictionary<string, Registration> Snapshot(string armKey)
    {
        lock (_gate)
        {
            var key = Convert.FromHexString(armKey);
            return _tokens.Values.ToDictionary(item => Mac(key, "a6t\0", item.Token), item => item, StringComparer.Ordinal);
        }
    }

    internal static string Mac(byte[] key, string prefix, string value)
    {
        var digest = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(prefix + value))).ToLowerInvariant();
        return Convert.ToHexString(HMACSHA256.HashData(key, Encoding.ASCII.GetBytes(digest))).ToLowerInvariant();
    }

    private void OnScriptParsed(string json)
    {
        try { using var doc = JsonDocument.Parse(json); var root = doc.RootElement;
            ScriptParsed(root.GetProperty("scriptId").GetString() ?? "", root.GetProperty("url").GetString() ?? "", root.GetProperty("hash").GetString() ?? ""); }
        catch { Invalidate("NETWORK_SCRIPT_REPORT_UNREADABLE"); }
    }

    private void OnResolved(string json)
    {
        try { using var doc = JsonDocument.Parse(json); var root = doc.RootElement; var at = root.GetProperty("location");
            ResolveBreakpoint(root.GetProperty("breakpointId").GetString() ?? "", at.GetProperty("scriptId").GetString() ?? "",
                at.GetProperty("lineNumber").GetInt32(), at.GetProperty("columnNumber").GetInt32()); }
        catch { Invalidate("NETWORK_RESOLUTION_UNREADABLE"); }
    }
}

internal sealed record NetworkOperation(string OperationId, int Sequence, int ExecutionId, string Status, string? CallsiteId, string? Method, string? Path);
internal sealed record NetworkCausalityEvidence(string State, string Reason, string? InteractionId, string? DocumentGeneration,
    IReadOnlyList<NetworkOperation> Operations)
{
    public int ConfirmedCount => Operations.Count(item => item.Status == NetworkStatus.Confirmed);
    public static NetworkCausalityEvidence Unavailable(string reason) => new("UNVERIFIED", reason, null, null, []);
}

/// <summary>Authenticated, gap-free TRACET6 stream of exact operation instances.</summary>
internal sealed class NetworkCausalityStream(ExecutionAuthority authority)
{
    public const string Prefix = "TRACET6|";
    private sealed record Op(int Sequence, int Tree, int Execution, int EventIdentity, int Instance, int Epoch,
        string TokenMac, string RouteMac, bool Started);
    private readonly List<Op> _ops = [];
    private readonly List<string> _bodies = [];
    internal IReadOnlyList<string> Bodies => _bodies;
    private int _sequence;
    private int _expectedCount = -1;
    private bool _overflow;
    private bool _ended;
    private string? _violation;
    private int _tree;
    private int _eventIdentity;
    private int _instance;
    private NetworkCausalityRegistry? _evaluatedRegistry;
    private NetworkCausalitySet? _evaluatedSet;
    private bool _evaluatedBarrier;

    internal bool BelongsTo(ExecutionAuthority expectedAuthority) => ReferenceEquals(authority, expectedAuthority);
    internal bool HasRuntimeWitnessEvaluation => _evaluatedRegistry is not null;

    // S2 reads the actual stream and registry again. A caller-created evidence
    // object or CONFIRMED string cannot substitute for this producer instance.
    internal NetworkCausalityEvidence ReevaluateForRuntimeWitness(ExecutionAuthority expectedAuthority,
        NetworkCausalityRegistry expectedRegistry)
    {
        if (!ReferenceEquals(authority, expectedAuthority) || !ReferenceEquals(_evaluatedRegistry, expectedRegistry) ||
            !ReferenceEquals(_evaluatedSet, expectedRegistry.Set) || !_evaluatedBarrier)
            return NetworkCausalityEvidence.Unavailable(NetworkStatus.Receipt);
        return EvaluateCore(authority.Evaluate(), expectedRegistry, true);
    }

    public bool OnMessage(string message)
    {
        if (!message.StartsWith(Prefix, StringComparison.Ordinal)) return false;
        // BEGIN + at most 1,000 operations + END. Refuse oversized or excess
        // page-posted frames before splitting or retaining any of their bytes.
        if (message.Length > 2048 || _sequence >= 1002)
        {
            _violation ??= NetworkStatus.Limit;
            return true;
        }
        if (_violation is not null) return true;
        try
        {
            var p = message.Split('|');
            var (document, epoch) = authority.AckIdentity;
            if (p.Length < 8 || p[1] != authority.ArmId || p[2] != authority.ArmKeyForScript || p[3] != document ||
                int.Parse(p[4], CultureInfo.InvariantCulture) != epoch || int.Parse(p[5], CultureInfo.InvariantCulture) != _sequence + 1 || _ended)
                throw new FormatException();
            _sequence++;
            if (p[6] == "BEGIN" && _expectedCount < 0 && p.Length == 12)
            {
                _tree = int.Parse(p[7], CultureInfo.InvariantCulture);
                _eventIdentity = int.Parse(p[8], CultureInfo.InvariantCulture);
                _instance = int.Parse(p[9], CultureInfo.InvariantCulture);
                _expectedCount = int.Parse(p[10], CultureInfo.InvariantCulture);
                _overflow = p[11] == "1";
                if (_expectedCount < 0 || _expectedCount > 1000 || p[11] is not ("0" or "1")) throw new FormatException();
            }
            else if (p[6] == "OP" && _expectedCount >= 0 && p.Length == 16 && _ops.Count < _expectedCount)
            {
                var item = new Op(int.Parse(p[7], CultureInfo.InvariantCulture), int.Parse(p[8], CultureInfo.InvariantCulture),
                    int.Parse(p[9], CultureInfo.InvariantCulture), int.Parse(p[10], CultureInfo.InvariantCulture),
                    int.Parse(p[11], CultureInfo.InvariantCulture), int.Parse(p[12], CultureInfo.InvariantCulture), p[13], p[14], p[15] == "1");
                if (item.Sequence != _ops.Count + 1 || p[15] is not ("0" or "1") ||
                    !(item.TokenMac == "-" || Regex.IsMatch(item.TokenMac, "^[a-f0-9]{64}$")) ||
                    !(item.RouteMac == "-" || Regex.IsMatch(item.RouteMac, "^[a-f0-9]{64}$"))) throw new FormatException();
                _ops.Add(item);
            }
            else if (p[6] == "END" && p.Length == 8 && int.Parse(p[7], CultureInfo.InvariantCulture) == _ops.Count &&
                     _ops.Count == _expectedCount) _ended = true;
            else throw new FormatException();
            _bodies.Add(string.Join('|', p.Skip(6)));
        }
        catch { _violation ??= NetworkStatus.Gap; }
        return true;
    }

    public NetworkCausalityEvidence Evaluate(ExecutionProvenance execution, NetworkCausalityRegistry? registry, bool barrier)
    {
        _evaluatedRegistry = registry; _evaluatedSet = registry?.Set; _evaluatedBarrier = barrier;
        return EvaluateCore(execution, registry, barrier);
    }

    private NetworkCausalityEvidence EvaluateCore(ExecutionProvenance execution, NetworkCausalityRegistry? registry, bool barrier)
    {
        if (_violation is not null) return NetworkCausalityEvidence.Unavailable(_violation);
        if (!_ended) return NetworkCausalityEvidence.Unavailable(NetworkStatus.Gap);
        if (_overflow) return NetworkCausalityEvidence.Unavailable(NetworkStatus.Limit);
        if (execution.RuntimeHandlerExecution != ExecutionProvenance.Confirmed) return NetworkCausalityEvidence.Unavailable(NetworkStatus.Interaction);
        if (registry?.State != "READY" || registry.Set?.IsReady != true || !barrier) return NetworkCausalityEvidence.Unavailable(NetworkStatus.Receipt);
        var root = authority.BoundRoot;
        var (doc, epoch) = authority.AckIdentity;
        if (doc is null || root is null || root.Value.TreeId != _tree || root.Value.EventIdentity != _eventIdentity || root.Value.Instance != _instance)
            return NetworkCausalityEvidence.Unavailable(NetworkStatus.Interaction);
        var byMac = registry.Snapshot(authority.ArmKeyForScript);
        var key = Convert.FromHexString(authority.ArmKeyForScript);
        var result = new List<NetworkOperation>();
        foreach (var op in _ops)
        {
            var reason = NetworkStatus.Confirmed;
            NetworkCallsite? site = null;
            if (op.Tree != _tree || op.EventIdentity != _eventIdentity || op.Instance != _instance ||
                !authority.IsExactRootExecution(op.Execution)) reason = NetworkStatus.Interaction;
            else if (op.Epoch != epoch) reason = NetworkStatus.Generation;
            else if (!op.Started) reason = NetworkStatus.NotStarted;
            else if (op.TokenMac == "-" || !byMac.TryGetValue(op.TokenMac, out var entry)) reason = NetworkStatus.Callsite;
            else if (entry.Taint is not null || entry.Resolutions == 0) reason = NetworkStatus.Receipt;
            else
            {
                site = entry.Site;
                var routeDigest = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("a6r\0" + site.Method + "\0" + site.Route))).ToLowerInvariant();
                if (op.RouteMac != NetworkCausalityRegistry.Mac(key, "a6r\0", routeDigest)) reason = NetworkStatus.Route;
            }
            result.Add(new NetworkOperation(authority.ArmId + ":" + op.Sequence.ToString(CultureInfo.InvariantCulture), op.Sequence, op.Execution, reason,
                reason == NetworkStatus.Confirmed ? site?.Id : null,
                reason == NetworkStatus.Confirmed ? site?.Method : null,
                reason == NetworkStatus.Confirmed ? site?.Route : null));
        }
        return new NetworkCausalityEvidence(result.Any(item => item.Status == NetworkStatus.Confirmed) ? "CONFIRMED" : "UNVERIFIED",
            result.Count == 0 ? NetworkStatus.NoObservedOperation : result.FirstOrDefault(item => item.Status != NetworkStatus.Confirmed)?.Status ?? NetworkStatus.Confirmed,
            authority.ArmId, doc + ":" + epoch.ToString(CultureInfo.InvariantCulture), result);
    }
}
