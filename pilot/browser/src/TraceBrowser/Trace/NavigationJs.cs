using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

// A single statement is essential: a function-entry breakpoint is not evidence
// of arbitrary subsequent control flow. No eval, callbacks, coercion, aliases,
// additional statements, dynamic path segments or jQuery expressions are admitted.
internal sealed record NavigationJsSite(string Token, string AttributeHash, string Operation, string Receiver, string Path,
    string Script, int FirstLine, int LastLine, string EventType)
{
    internal string? DelegatedNode { get; init; }
    internal string? DelegatedSourceHash { get; init; }
}

internal static class NavigationJqueryGrammar
{
    // Deliberately bounded: exact guarded data read followed by one assignment.
    private static readonly Regex Handler = new("^function\\s*\\(e\\)\\s*\\{\\s*if\\s*\\(\\$\\(e\\.target\\)\\.closest\\('(?:a, button, \\.copy-iban-btn|a, button)'\\)\\.length\\s*>\\s*0\\)\\s*return;\\s*var\\s+href\\s*=\\s*\\$\\(this\\)\\.data\\('href'\\);\\s*if\\s*\\(href\\)\\s*\\{\\s*window\\.location\\.href\\s*=\\s*href;\\s*\\}\\s*\\}$", RegexOptions.CultureInvariant);
    internal static bool Accepts(string code, string path) => code.Length <= 2048 && Handler.IsMatch(code) &&
        Regex.IsMatch(path, "^/[A-Za-z][A-Za-z0-9._~-]*(?:/[A-Za-z0-9][A-Za-z0-9._~-]*)*/?$", RegexOptions.CultureInvariant) &&
        !path.Split('/').Any(p => p is "." or "..");
}

internal static class NavigationJsGrammar
{
    private static readonly Regex Statement = new("^\\s*(?:(?<receiver>window\\.location|location)(?:\\.(?<op>href)\\s*=\\s*|\\.(?<op>assign|replace)\\s*\\(\\s*)|(?<receiver>window\\.location)\\s*=\\s*)(?<q>['\"])(?<path>/[A-Za-z][A-Za-z0-9._~/-]*)(?:\\?(?<query>[A-Za-z][A-Za-z0-9_-]*=))?\\k<q>(?<value>\\s*\\+\\s*this\\.value)?\\s*(?<close>\\))?\\s*;?\\s*$", RegexOptions.CultureInvariant);
    private static readonly Regex Path = new("^/(?:[A-Za-z][A-Za-z0-9._~-]{0,127})(?:/[A-Za-z0-9][A-Za-z0-9._~-]{0,127})*/?$", RegexOptions.CultureInvariant);
    internal static (string Operation, string Receiver, string Path)? Parse(string code, string type)
    {
        if (code.Length > 2048 || type is not ("click" or "change")) return null;
        var m = Statement.Match(code);
        if (!m.Success) return null;
        var op = m.Groups["op"].Value;
        if (op.Length == 0) op = "window";
        if ((op is "assign" or "replace") != m.Groups["close"].Success) return null;
        if (m.Groups["query"].Success != m.Groups["value"].Success || m.Groups["value"].Success && type != "change") return null;
        var path = m.Groups["path"].Value;
        if (!Path.IsMatch(path) || path.Split('/').Any(p => p is "." or "..")) return null;
        return (op, m.Groups["receiver"].Value, path);
    }
}

// Per-arm authority. The page never supplies a script identity, route or verdict.
// A source attribute digest admits only the exact snapshot inline statement;
// a host-owned V8 breakpoint names its real function object. Its authenticated
// entry is provisional until the browser's sole synchronous initiator matches.
internal sealed class NavigationJsStream(ExecutionAuthority authority)
{
    internal const string Prefix = "TRACENJ1|";
    internal readonly Dictionary<string, NavigationJsSite> Sites = new(StringComparer.Ordinal);
    private readonly List<string> _breakpoints = [];
    private CoreWebView2? _core;
    private CoreWebView2DevToolsProtocolEventReceiver? _scriptReceiver;
    private EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs>? _scriptHandler;
    private string? _failure;
    private string[]? _entry;
    internal bool Enabled { get; private set; }
    internal bool OriginVerified { get; set; }
    internal bool DelegatedSourceVerified { get; set; }
    internal string? EnteredDelegatedSourceHash => _entry is null ? null : Sites.GetValueOrDefault(_entry[7])?.DelegatedSourceHash;
    internal string? EnteredAttributeHash => _entry is null ? null : Sites.GetValueOrDefault(_entry[7])?.AttributeHash;
    internal string? EnteredDelegatedNode => _entry is null ? null : Sites.GetValueOrDefault(_entry[7])?.DelegatedNode;

    internal async Task<bool> PrepareAsync(CoreWebView2 core, HostCapability capability, IReadOnlySet<string> hashes)
    {
        Enabled = true; _core = core;
        var arm = JsonSerializer.Serialize(authority.ArmId);
        var auth = JsonSerializer.Serialize(capability.Mac("navjs-prepare|" + authority.ArmId));
        try
        {
            await core.CallDevToolsProtocolMethodAsync("Debugger.enable", "{}").ConfigureAwait(true);
            using var manifest = JsonDocument.Parse(await core.ExecuteScriptAsync($"window.__traceEventRegistryV2.navJsPrepare({arm},{auth})").ConfigureAwait(true));
            if (manifest.RootElement.ValueKind != JsonValueKind.Array || manifest.RootElement.GetArrayLength() > 512) throw new FormatException();
            foreach (var item in manifest.RootElement.EnumerateArray())
            {
                var token = item.GetProperty("token").GetString()!;
                var code = item.GetProperty("code").GetString()!;
                var type = item.GetProperty("type").GetString()!;
                var hash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(code)));
                var parsed = NavigationJsGrammar.Parse(code, type);
                if (parsed is null || !hashes.Contains(hash) || !Regex.IsMatch(token, "^[a-f0-9]{32}$")) continue;
                var functionAuth = JsonSerializer.Serialize(capability.Mac($"navjs-function|{authority.ArmId}|{token}"));
                var tokenJson = JsonSerializer.Serialize(token);
                using var result = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", JsonSerializer.Serialize(new {
                    expression = $"window.__traceEventRegistryV2.navJsFunction({arm},{tokenJson},{functionAuth})", returnByValue = false,
                    objectGroup = "trace-navjs-" + authority.ArmId })).ConfigureAwait(true));
                var function = result.RootElement.GetProperty("result");
                if (result.RootElement.TryGetProperty("exceptionDetails", out _) || function.GetProperty("type").GetString() != "function") throw new FormatException();
                var objectId = function.GetProperty("objectId").GetString();
                using var properties = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.getProperties", JsonSerializer.Serialize(new { objectId, ownProperties = true })).ConfigureAwait(true));
                var location = properties.RootElement.GetProperty("internalProperties").EnumerateArray().Single(p => p.GetProperty("name").GetString() == "[[FunctionLocation]]").GetProperty("value").GetProperty("value");
                var scriptId = location.GetProperty("scriptId").GetString()!;
                using var live = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Debugger.getScriptSource", JsonSerializer.Serialize(new { scriptId })).ConfigureAwait(true));
                var text = live.RootElement.GetProperty("scriptSource").GetString()!;
                // Browser-generated inline function wrapper only. The original
                // function source is also checked privately on every entry.
                var expected = "function on" + type + "(event) {\n" + code + "\n}";
                if (text != expected) continue;
                var firstLine = location.GetProperty("lineNumber").GetInt32() + 1;
                var site = new NavigationJsSite(token, hash, parsed.Value.Operation, parsed.Value.Receiver, parsed.Value.Path, scriptId, firstLine, firstLine + code.Count(c => c == '\n'), type);
                var entryAuth = JsonSerializer.Serialize(capability.Mac($"navjs-enter|{authority.ArmId}|{token}|{site.Operation}|{site.Path}"));
                var condition = $"window.__traceEventRegistryV2.navJsEnter({arm},{tokenJson},{entryAuth},{JsonSerializer.Serialize(site.Operation)},{JsonSerializer.Serialize(site.Path)},()=>{site.Receiver},()=>this,()=>window),false";
                using var registered = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Debugger.setBreakpointOnFunctionCall", JsonSerializer.Serialize(new { objectId, condition })).ConfigureAwait(true));
                _breakpoints.Add(registered.RootElement.GetProperty("breakpointId").GetString()!);
                Sites.Add(token, site);
            }
            return true;
        }
        catch (Exception e) when (e is System.Runtime.InteropServices.COMException or InvalidOperationException or JsonException or FormatException or KeyNotFoundException)
        { _failure = NavigationStatus.Witness; return true; }
    }

    internal async Task PrepareJqueryAsync(CoreWebView2 core, HostCapability capability, IReadOnlySet<string> sourceHashes, bool official)
    {
        // jQuery profile observation is only admission to descriptor inspection,
        // never callback evidence. Every actual helper gets its own V8 identity.
        if (!official || sourceHashes.Count == 0) return;
        const string jqueryHash = "fc9a93dd241f6b045cbff0481cf4e1901becd0e12fb45166a8f17f95823f0b1a";
        var roles = new Dictionary<string, int> { ["jquery"] = 1063, ["init"] = 22305, ["closest"] = 23229, ["_data"] = 31257, ["data"] = 31359,
            ["on"] = 44460, ["add"] = 37685, ["dispatch"] = 39413 };
        var arm = JsonSerializer.Serialize(authority.ArmId);
        try
        {
            _scriptReceiver = core.GetDevToolsProtocolEventReceiver("Debugger.scriptParsed");
            _scriptHandler = (_, args) => {
                try { using var changed = JsonDocument.Parse(args.ParameterObjectAsJson);
                    if (changed.RootElement.TryGetProperty("isLiveEdit", out var edit) && edit.GetBoolean()) _failure = NavigationStatus.Witness; }
                catch (JsonException) { _failure = NavigationStatus.Witness; }
            };
            _scriptReceiver.DevToolsProtocolEventReceived += _scriptHandler;
            using var manifest = JsonDocument.Parse(await core.ExecuteScriptAsync($"window.__traceEventRegistryV2.navJqPrepare({arm},{JsonSerializer.Serialize(capability.Mac("navjq-prepare|" + authority.ArmId))})").ConfigureAwait(true));
            if (manifest.RootElement.ValueKind != JsonValueKind.Array || manifest.RootElement.GetArrayLength() > 512) return;
            var handlers = new Dictionary<(string Script, int Line, int Column), (string ObjectId, List<NavigationJsSite> Sites)>();
            var assignments = new Dictionary<(string Script, int Line), List<NavigationJsSite>>();
            foreach (var item in manifest.RootElement.EnumerateArray())
            {
                var token = item.GetProperty("token").GetString()!; var code = item.GetProperty("code").GetString()!;
                var path = item.GetProperty("path").GetString()!; var node = item.GetProperty("node").GetString()!;
                if (!Regex.IsMatch(token, "^[a-f0-9]{32}$") || !Regex.IsMatch(node, "^[1-9][0-9]{0,9}$") || !NavigationJqueryGrammar.Accepts(code, path)) continue;
                var tokenJson = JsonSerializer.Serialize(token);
                string? handlerId = null, scriptId = null, source = null;
                var handlerLine = 0; var handlerColumn = 0;
                var admitted = true;
                foreach (var role in roles.Keys.Append("handler"))
                {
                    var auth = capability.Mac($"navjq-function|{authority.ArmId}|{token}|{role}");
                    using var answer = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", JsonSerializer.Serialize(new {
                        expression = $"window.__traceEventRegistryV2.navJqFunction({arm},{tokenJson},{JsonSerializer.Serialize(role)},{JsonSerializer.Serialize(auth)})",
                        returnByValue = false, objectGroup = "trace-navjs-" + authority.ArmId })).ConfigureAwait(true));
                    var function = answer.RootElement.GetProperty("result");
                    if (answer.RootElement.TryGetProperty("exceptionDetails", out _) || function.GetProperty("type").GetString() != "function" ||
                        function.TryGetProperty("subtype", out var sub) && sub.GetString() == "proxy") { admitted = false; break; }
                    var objectId = function.GetProperty("objectId").GetString();
                    using var properties = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.getProperties", JsonSerializer.Serialize(new { objectId, ownProperties = true })).ConfigureAwait(true));
                    var locations = properties.RootElement.GetProperty("internalProperties").EnumerateArray().Where(p => p.GetProperty("name").GetString() == "[[FunctionLocation]]").ToArray();
                    if (locations.Length != 1) { admitted = false; break; }
                    var location = locations[0].GetProperty("value").GetProperty("value"); var id = location.GetProperty("scriptId").GetString()!;
                    using var live = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Debugger.getScriptSource", JsonSerializer.Serialize(new { scriptId = id })).ConfigureAwait(true));
                    var text = live.RootElement.GetProperty("scriptSource").GetString()!;
                    if (text.Length > 8 * 1024 * 1024) { admitted = false; break; }
                    var hash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
                    if (role != "handler")
                    {
                        var normalized = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text.Replace("\r\n", "\n", StringComparison.Ordinal))));
                        if (normalized != jqueryHash || location.GetProperty("lineNumber").GetInt32() != 1 || location.GetProperty("columnNumber").GetInt32() != roles[role]) { admitted = false; break; }
                    }
                    else
                    {
                        var index = text.IndexOf(code, StringComparison.Ordinal);
                        if (!sourceHashes.Contains(hash) || index < 0 || text.IndexOf(code, index + 1, StringComparison.Ordinal) >= 0 ||
                            text[..index].Count(c => c == '\n') != location.GetProperty("lineNumber").GetInt32()) { admitted = false; break; }
                        handlerId = objectId; scriptId = id; source = text;
                        handlerLine = location.GetProperty("lineNumber").GetInt32();
                        handlerColumn = location.GetProperty("columnNumber").GetInt32();
                    }
                }
                if (!admitted || handlerId is null || scriptId is null || source is null) continue;
                var line = source[..(source.IndexOf(code, StringComparison.Ordinal) + code.IndexOf("window.location.href", StringComparison.Ordinal))].Count(c => c == '\n');
                var site = new NavigationJsSite(token, Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(code))), "href", "window.location", path, scriptId, line, line, "click") { DelegatedNode = node,
                    DelegatedSourceHash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(source))) };
                var handlerKey = (scriptId, handlerLine, handlerColumn);
                if (!handlers.TryGetValue(handlerKey, out var group))
                {
                    group = (handlerId, []);
                    handlers.Add(handlerKey, group);
                }
                else
                {
                    // Runtime remote object IDs can differ for the same function.
                    // Equal source locations alone do not prove object identity.
                    using var same = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.callFunctionOn", JsonSerializer.Serialize(new {
                        objectId = group.ObjectId, functionDeclaration = "function(other){return this===other;}",
                        arguments = new[] { new { objectId = handlerId } }, returnByValue = true })).ConfigureAwait(true));
                    if (same.RootElement.TryGetProperty("exceptionDetails", out _) ||
                        same.RootElement.GetProperty("result").GetProperty("value").ValueKind != JsonValueKind.True) throw new FormatException();
                }
                group.Sites.Add(site);
                var assignmentKey = (scriptId, line);
                if (!assignments.TryGetValue(assignmentKey, out var sites)) assignments.Add(assignmentKey, sites = []);
                sites.Add(site);
                Sites.Add(token, site);
            }
            // Each condition visits the admitted per-node plans. The registry
            // binds only the plan whose node is the actual delegated this and
            // currentTarget in the same trusted dispatch; order is not evidence.
            string Witness(IEnumerable<NavigationJsSite> sites, string stage) => string.Join(",", sites.Select(site =>
                $"window.__traceEventRegistryV2.navJqWitness({arm},{JsonSerializer.Serialize(site.Token)},{JsonSerializer.Serialize(capability.Mac($"navjq-{stage}|{authority.ArmId}|{site.Token}"))},{JsonSerializer.Serialize(stage)},()=>this,()=>e,()=>href,()=>window)")) + ",false";
            foreach (var group in handlers.Values)
            {
                using var entry = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Debugger.setBreakpointOnFunctionCall", JsonSerializer.Serialize(new { objectId = group.ObjectId, condition = Witness(group.Sites, "entry") })).ConfigureAwait(true));
                _breakpoints.Add(entry.RootElement.GetProperty("breakpointId").GetString()!);
            }
            foreach (var (key, sites) in assignments)
            {
                using var assignment = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Debugger.setBreakpoint", JsonSerializer.Serialize(new { location = new { scriptId = key.Script, lineNumber = key.Line, columnNumber = 0 }, condition = Witness(sites, "assign") })).ConfigureAwait(true));
                var actual = assignment.RootElement.GetProperty("actualLocation");
                if (actual.GetProperty("scriptId").GetString() != key.Script || actual.GetProperty("lineNumber").GetInt32() != key.Line) { _failure = NavigationStatus.Witness; }
                _breakpoints.Add(assignment.RootElement.GetProperty("breakpointId").GetString()!);
            }
        }
        catch (Exception e) when (e is System.Runtime.InteropServices.COMException or InvalidOperationException or JsonException or FormatException or KeyNotFoundException or ArgumentException)
        { _failure = NavigationStatus.Witness; }
    }

    internal async Task DisposeAsync()
    {
        if (_core is null) return;
        if (_scriptReceiver is not null && _scriptHandler is not null) _scriptReceiver.DevToolsProtocolEventReceived -= _scriptHandler;
        _scriptReceiver = null; _scriptHandler = null;
        var ids = _breakpoints.ToArray(); _breakpoints.Clear();
        foreach (var id in ids)
            try { await _core.CallDevToolsProtocolMethodAsync("Debugger.removeBreakpoint", JsonSerializer.Serialize(new { breakpointId = id })).ConfigureAwait(true); }
            catch (Exception e) when (e is System.Runtime.InteropServices.COMException or InvalidOperationException or ObjectDisposedException) { }
        try { await _core.CallDevToolsProtocolMethodAsync("Runtime.releaseObjectGroup", JsonSerializer.Serialize(new { objectGroup = "trace-navjs-" + authority.ArmId })).ConfigureAwait(true); }
        catch (Exception e) when (e is System.Runtime.InteropServices.COMException or InvalidOperationException or ObjectDisposedException) { }
    }

    internal bool OnMessage(string message)
    {
        if (!message.StartsWith(Prefix, StringComparison.Ordinal)) return false;
        var p = message.Split('|');
        // Unauthenticated page messages cannot invalidate or authorize this arm.
        if (p.Length < 3 || p[1] != authority.ArmId || p[2] != authority.ArmKeyForScript) return true;
        if (!Enabled || message.Length > 1024 || p.Length != 13 || _entry is not null) { _failure = NavigationStatus.Gap; return true; }
        var (doc, epoch) = authority.AckIdentity;
        if (p[3] != doc || p[4] != epoch.ToString(CultureInfo.InvariantCulture) || p[5] != "1" || p[6] != "ENTRY" ||
            !Sites.TryGetValue(p[7], out var site) || p[11] != site.EventType || p[12] != "1") { _failure = NavigationStatus.Interaction; return true; }
        _entry = p;
        return true;
    }

    internal NavigationCausalityEvidence Evaluate()
    {
        if (_failure is not null) return NavigationCausalityEvidence.Unavailable(_failure);
        if (_entry is null) return NavigationCausalityEvidence.Unavailable(NavigationStatus.NoFact);
        var p = _entry;
        var bound = authority.BoundRoot;
        var site = Sites[p[7]];
        if (!(site.DelegatedNode is null ? OriginVerified : DelegatedSourceVerified) || !authority.HasAuthoritativeNavigationRoot || bound is null || p[8] != bound.Value.TreeId.ToString(CultureInfo.InvariantCulture) ||
            p[9] != bound.Value.EventIdentity.ToString(CultureInfo.InvariantCulture) || p[10] != bound.Value.Instance.ToString(CultureInfo.InvariantCulture) ||
            p[11] != authority.BoundEventType) return NavigationCausalityEvidence.Unavailable(NavigationStatus.Interaction);
        var (doc, epoch) = authority.AckIdentity;
        return new("CONFIRMED", NavigationStatus.Confirmed, authority.ArmId, doc + ":" + epoch.ToString(CultureInfo.InvariantCulture),
            [new(authority.ArmId + ":1", 1, NavigationStatus.Confirmed, "JS_LOCATION", "GET", site.Path, null, null) { JsSite = site }]);
    }
}
