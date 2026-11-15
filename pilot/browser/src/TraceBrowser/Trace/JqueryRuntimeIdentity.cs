using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

// Identity observations are never execution, source or callback authority.
internal sealed record JqueryScriptIdentity(string Match, string Sha256, string LfSha256);
internal sealed record JqueryPageIdentity(string State, JqueryScriptIdentity[] Scripts, string? ProfileSha256 = null)
{
    public string Observation => "OBSERVED";
    public static JqueryPageIdentity Unknown() => new("UNKNOWN", []);
}
internal sealed record JqueryFunctionLocation(string ScriptHash, int LineNumber, int ColumnNumber);
internal sealed record JqueryCatalogEntry(string Id, string Distribution, string Sha256, string BomStrippedSha256,
    string LfSha256, string Match, JqueryFunctionLocation? On);
internal sealed record JqueryRuntimeBinding(string Jquery, string? Migrate, JqueryFunctionLocation? On,
    JqueryFunctionLocation? Add, JqueryFunctionLocation? Dispatch);
internal sealed record JqueryRuntimeCatalog(int Schema, string Authority, string CatalogSha256, string ProfilesSha256,
    JqueryCatalogEntry[] Entries, JqueryRuntimeBinding[] Bindings)
{
    public static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };
    public static JqueryRuntimeCatalog Load()
    {
        using var stream = typeof(JqueryRuntimeCatalog).Assembly.GetManifestResourceStream("TRACE_BROWSER.jquery-runtime-catalog.json")
            ?? throw new InvalidOperationException("JQUERY_RUNTIME_CATALOG_MISSING");
        var catalog = JsonSerializer.Deserialize<JqueryRuntimeCatalog>(stream, JsonOptions)
            ?? throw new InvalidOperationException("JQUERY_RUNTIME_CATALOG_INVALID");
        var hex = new Regex("^[a-f0-9]{64}$", RegexOptions.CultureInvariant);
        if (catalog.Schema != 1 || catalog.Authority != "HASH_INDEX_ONLY_NOT_CALLBACK_PROOF" ||
            !hex.IsMatch(catalog.CatalogSha256) || !hex.IsMatch(catalog.ProfilesSha256) ||
            catalog.Entries.Length != catalog.Entries.Select(x => x.Id).Distinct(StringComparer.Ordinal).Count() ||
            catalog.Entries.Any(x => !hex.IsMatch(x.Sha256) || !hex.IsMatch(x.BomStrippedSha256) || !hex.IsMatch(x.LfSha256) ||
                x.Distribution is not ("jquery" or "jquery-migrate") || !Regex.IsMatch(x.Match, "^MATCH_OFFICIAL_[A-Za-z0-9_.-]+$")))
            throw new InvalidOperationException("JQUERY_RUNTIME_CATALOG_INVALID");
        return catalog;
    }
}

/// <summary>Host CDP receiver; transient source hashing, descriptor-only function inspection.
/// No network bodies, function toString, getter invocation, page message or callback claim.</summary>
internal sealed class JqueryRuntimeIdentity : IDisposable
{
    internal const int MaxScripts = 20000;
    internal const int MaxSourceBytes = 8 * 1024 * 1024;
    private static readonly TimeSpan ReadTimeout = TimeSpan.FromSeconds(3);
    private sealed record Context(string Frame, bool Default);
    private sealed record Script(string Id, int Context, string Hash, string LfHash, JqueryCatalogEntry[] Candidates, bool Crlf);
    private readonly object _gate = new();
    private readonly JqueryRuntimeCatalog _catalog;
    private readonly Dictionary<int, Context> _contexts = [];
    private readonly Dictionary<string, Script> _scripts = new(StringComparer.Ordinal);
    private readonly Dictionary<string, (string Hash, int Context)> _seen = new(StringComparer.Ordinal);
    private readonly List<Task> _pending = [];
    private readonly SemaphoreSlim _reads = new(4);
    private readonly List<(CoreWebView2DevToolsProtocolEventReceiver Receiver, EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> Handler)> _receivers = [];
    private CoreWebView2? _core;
    private long _epoch, _revision;
    private bool _failed, _disposed;
    internal Func<string, string, Task<string>>? CdpForTest { get; set; }

    public JqueryRuntimeIdentity(JqueryRuntimeCatalog? catalog = null) => _catalog = catalog ?? JqueryRuntimeCatalog.Load();
    internal long Epoch { get { lock (_gate) return _epoch; } }
    private Task<string> Call(string method, string args) =>
        (CdpForTest is { } test ? test(method, args) : _core!.CallDevToolsProtocolMethodAsync(method, args)).WaitAsync(ReadTimeout);
    public async Task AttachAsync(CoreWebView2 core)
    {
        _core = core;
        try
        {
            Listen("Runtime.executionContextsCleared");
            Listen("Runtime.executionContextDestroyed");
            Listen("Runtime.executionContextCreated");
            Listen("Debugger.scriptParsed");
            await Call("Runtime.enable", "{}").ConfigureAwait(true);
            await Call("Debugger.enable", "{}").ConfigureAwait(true);
        }
        catch (Exception e) when (SafeFailure(e)) { lock (_gate) _failed = true; }
    }
    private void Listen(string method)
    {
        var receiver = _core!.GetDevToolsProtocolEventReceiver(method);
        EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> handler = (_, args) => Receive(method, args.ParameterObjectAsJson);
        receiver.DevToolsProtocolEventReceived += handler;
        _receivers.Add((receiver, handler));
    }
    internal void Receive(string method, string json)
    {
        lock (_gate)
        {
            if (_disposed) return;
            try
            {
                using var doc = JsonDocument.Parse(json);
                var p = doc.RootElement;
                switch (method)
                {
                    case "Runtime.executionContextsCleared":
                        _epoch++; _revision++; _contexts.Clear(); _scripts.Clear(); _seen.Clear(); _pending.Clear(); _failed = false;
                        break;
                    case "Runtime.executionContextDestroyed":
                        var dead = p.GetProperty("executionContextId").GetInt32();
                        _contexts.Remove(dead); _revision++;
                        foreach (var deadId in _scripts.Values.Where(s => s.Context == dead).Select(s => s.Id).ToArray()) _scripts.Remove(deadId);
                        break;
                    case "Runtime.executionContextCreated":
                        var c = p.GetProperty("context");
                        if (c.TryGetProperty("auxData", out var aux) && aux.TryGetProperty("frameId", out var frame) &&
                            aux.TryGetProperty("isDefault", out var def))
                        {
                            _contexts[c.GetProperty("id").GetInt32()] = new(frame.GetString()!, def.GetBoolean()); _revision++;
                        }
                        break;
                    case "Debugger.scriptParsed":
                        var id = p.GetProperty("scriptId").GetString()!;
                        var hash = p.GetProperty("hash").GetString()!;
                        var context = p.GetProperty("executionContextId").GetInt32();
                        if (!Regex.IsMatch(hash, "^[a-f0-9]{64}$") || string.IsNullOrEmpty(id)) { _failed = true; break; }
                        if (p.TryGetProperty("isLiveEdit", out var edited) && edited.GetBoolean()) { _failed = true; break; }
                        if (_seen.TryGetValue(id, out var old)) { if (old != (hash, context)) _failed = true; break; }
                        if (_seen.Count >= MaxScripts) { _failed = true; break; }
                        _seen.Add(id, (hash, context)); _revision++;
                        _pending.Add(ReadScriptAsync(id, context, hash, _epoch));
                        break;
                }
            }
            catch (Exception e) when (SafeFailure(e)) { _failed = true; }
        }
    }
    private async Task ReadScriptAsync(string id, int context, string reported, long epoch)
    {
        await _reads.WaitAsync().ConfigureAwait(true);
        try
        {
            lock (_gate) if (_disposed || epoch != _epoch) return;
            using var answer = JsonDocument.Parse(await Call("Debugger.getScriptSource", JsonSerializer.Serialize(new { scriptId = id })).ConfigureAwait(true));
            var source = answer.RootElement.GetProperty("scriptSource").GetString() ?? throw new InvalidOperationException();
            if (source.Length > MaxSourceBytes || Encoding.UTF8.GetByteCount(source) > MaxSourceBytes) throw new InvalidOperationException();
            var hash = Sha(source);
            if (hash != reported) throw new InvalidOperationException();
            var normalized = (source.StartsWith('\uFEFF') ? source[1..] : source).Replace("\r\n", "\n", StringComparison.Ordinal);
            var lf = Sha(normalized);
            var crlf = source.Contains("\r\n", StringComparison.Ordinal);
            var exact = _catalog.Entries.Where(e => e.Sha256 == hash || e.BomStrippedSha256 == hash).ToArray();
            var candidates = exact.Length > 0 ? exact : crlf ? _catalog.Entries.Where(e => e.LfSha256 == lf).ToArray() : [];
            lock (_gate) if (!_disposed && epoch == _epoch && _seen.ContainsKey(id))
                _scripts[id] = new(id, context, hash, lf, candidates, exact.Length == 0 && crlf);
        }
        catch (Exception e) when (SafeFailure(e)) { lock (_gate) if (epoch == _epoch) _failed = true; }
        finally { _reads.Release(); }
    }

    public async Task<JqueryPageIdentity> ObserveAsync(long? expectedEpoch = null)
    {
        long epoch, revision;
        Task[] pending;
        var group = "trace-jquery-identity-" + Guid.NewGuid().ToString("N");
        try
        {
            using var tree = JsonDocument.Parse(await Call("Page.getFrameTree", "{}").ConfigureAwait(true));
            var frame = tree.RootElement.GetProperty("frameTree").GetProperty("frame").GetProperty("id").GetString();
            int context;
            lock (_gate)
            {
                var contexts = _contexts.Where(c => c.Value.Default && c.Value.Frame == frame).Select(c => c.Key).ToArray();
                if (_disposed || _failed || contexts.Length != 1 || expectedEpoch is { } expected && expected != _epoch) return JqueryPageIdentity.Unknown();
                context = contexts[0];
                epoch = _epoch;
            }
            // Acquire only the global object, before the script/epoch barrier: this
            // host evaluation itself emits scriptParsed. No page property is evaluated.
            using var globalAnswer = JsonDocument.Parse(await Call("Runtime.evaluate", JsonSerializer.Serialize(new {
                expression = "globalThis", contextId = context, objectGroup = group, throwOnSideEffect = true, silent = true, disableBreaks = true
            })).ConfigureAwait(true));
            if (globalAnswer.RootElement.TryGetProperty("exceptionDetails", out _)) return JqueryPageIdentity.Unknown();
            var global = globalAnswer.RootElement.GetProperty("result");
            lock (_gate) { revision = _revision; pending = _pending.ToArray(); }
            await Task.WhenAll(pending).WaitAsync(ReadTimeout).ConfigureAwait(true);
            Script[] scripts;
            lock (_gate)
            {
                if (_disposed || _failed || epoch != _epoch || revision != _revision) return JqueryPageIdentity.Unknown();
                scripts = _scripts.Values.Where(s => s.Context == context).OrderBy(s => s.Hash, StringComparer.Ordinal).ThenBy(s => s.LfHash, StringComparer.Ordinal).ToArray();
            }
            var evidence = scripts.Select(s => new JqueryScriptIdentity(s.Candidates.Length == 1 ?
                s.Candidates[0].Match + (s.Crlf ? "_CRLF" : "") : "UNKNOWN", s.Hash, s.LfHash)).ToArray();
            var jq = scripts.Where(s => s.Candidates.Any(e => e.Distribution == "jquery")).ToArray();
            var migrate = scripts.Where(s => s.Candidates.Any(e => e.Distribution == "jquery-migrate")).ToArray();
            JqueryPageIdentity result;
            if (jq.Length > 1) result = new("MULTIPLE_INSTANCES", evidence);
            else if (jq.Length != 1 || jq[0].Candidates.Length != 1 || migrate.Length > 1 || migrate.Any(s => s.Candidates.Length != 1))
                result = new("UNKNOWN", evidence);
            else
            {
                var bindings = _catalog.Bindings.Where(b => b.Jquery == jq[0].Candidates[0].Id && b.Migrate == migrate.SingleOrDefault()?.Candidates[0].Id).ToArray();
                if (bindings.Length != 1 || bindings[0].On is null || bindings[0].Add is null || bindings[0].Dispatch is null)
                    result = new("UNKNOWN", evidence);
                else
                {
                    var b = bindings[0];
                    var state = await CheckFunctionsAsync(global, scripts, b).ConfigureAwait(true);
                    result = new(state, evidence, Sha(JsonSerializer.Serialize(b)));
                }
            }
            lock (_gate) return epoch == _epoch && revision == _revision && !_failed && !_disposed ? result : JqueryPageIdentity.Unknown();
        }
        catch (Exception e) when (SafeFailure(e)) { return JqueryPageIdentity.Unknown(); }
        finally
        {
            try { await Call("Runtime.releaseObjectGroup", JsonSerializer.Serialize(new { objectGroup = group })).ConfigureAwait(true); }
            catch (Exception e) when (SafeFailure(e)) { }
        }
    }

    private async Task<string> CheckFunctionsAsync(JsonElement global, Script[] scripts, JqueryRuntimeBinding binding)
    {
            var jq = await DataPropertyAsync(global, "jQuery").ConfigureAwait(true);
            if (jq is null) jq = await DataPropertyAsync(global, "$").ConfigureAwait(true);
            if (jq is null || jq.Value.GetProperty("type").GetString() != "function") return "UNKNOWN";
            var fn = await DataPropertyAsync(jq.Value, "fn").ConfigureAwait(true);
            var ev = await DataPropertyAsync(jq.Value, "event").ConfigureAwait(true);
            if (fn is null || ev is null) return "PATCHED";
            foreach (var (obj, name, expected) in new[] { (fn.Value, "on", binding.On!), (ev.Value, "add", binding.Add!), (ev.Value, "dispatch", binding.Dispatch!) })
            {
                var actual = await DataPropertyAsync(obj, name).ConfigureAwait(true);
                if (actual is null || !await MatchesAsync(actual.Value, expected, scripts).ConfigureAwait(true)) return "PATCHED";
            }
            return "MATCH_OFFICIAL";
    }
    private async Task<JsonElement?> DataPropertyAsync(JsonElement obj, string name)
    {
        if (obj.TryGetProperty("subtype", out var subtype) && subtype.GetString() == "proxy" || !obj.TryGetProperty("objectId", out var id)) return null;
        using var p = JsonDocument.Parse(await Call("Runtime.getProperties", JsonSerializer.Serialize(new {
            objectId = id.GetString(), ownProperties = true, generatePreview = false
        })).ConfigureAwait(true));
        if (p.RootElement.TryGetProperty("exceptionDetails", out _)) return null;
        var found = p.RootElement.GetProperty("result").EnumerateArray().Where(x => x.GetProperty("name").GetString() == name).ToArray();
        if (found.Length != 1 || found[0].TryGetProperty("get", out _) || found[0].TryGetProperty("set", out _) || !found[0].TryGetProperty("value", out var value)) return null;
        return value.Clone();
    }
    private async Task<bool> MatchesAsync(JsonElement fn, JqueryFunctionLocation expected, Script[] scripts)
    {
        if (fn.GetProperty("type").GetString() != "function" || fn.TryGetProperty("subtype", out var subtype) && subtype.GetString() == "proxy" ||
            !fn.TryGetProperty("objectId", out var id)) return false;
        using var p = JsonDocument.Parse(await Call("Runtime.getProperties", JsonSerializer.Serialize(new { objectId = id.GetString(), ownProperties = true, generatePreview = false })).ConfigureAwait(true));
        if (p.RootElement.TryGetProperty("exceptionDetails", out _)) return false;
        if (!p.RootElement.TryGetProperty("internalProperties", out var internals)) return false;
        var locations = internals.EnumerateArray().Where(x => x.GetProperty("name").GetString() == "[[FunctionLocation]]").ToArray();
        if (locations.Length != 1) return false;
        var loc = locations[0].GetProperty("value").GetProperty("value");
        var script = scripts.SingleOrDefault(s => s.Id == loc.GetProperty("scriptId").GetString());
        // Pin exact script id, not just a matching line/column in another script.
        return script is { Candidates.Length: 1 } && script.Candidates[0].Sha256 == expected.ScriptHash &&
            loc.GetProperty("lineNumber").GetInt32() == expected.LineNumber && loc.GetProperty("columnNumber").GetInt32() == expected.ColumnNumber;
    }
    internal static string Sha(string source) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(source)));
    private static bool SafeFailure(Exception e) => e is COMException or InvalidOperationException or ObjectDisposedException or JsonException or
        KeyNotFoundException or FormatException or ArgumentException or TimeoutException or TaskCanceledException;
    public void Dispose()
    {
        lock (_gate) { _disposed = true; _epoch++; _scripts.Clear(); _contexts.Clear(); _seen.Clear(); }
        foreach (var (receiver, handler) in _receivers) receiver.DevToolsProtocolEventReceived -= handler;
        _receivers.Clear();
    }
}
