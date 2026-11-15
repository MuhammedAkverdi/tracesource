using System.Text.Json;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

internal static class JqueryRuntimeIdentityTests
{
    internal static string Resource(string name)
    {
        using var stream = typeof(JqueryRuntimeIdentityTests).Assembly.GetManifestResourceStream("TRACE_BROWSER." + name)!;
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd().Replace("\r\n", "\n", StringComparison.Ordinal);
    }
    public static void Run(TestLog log) => RunAsync(log).GetAwaiter().GetResult();

    private sealed class Harness : IDisposable
    {
        internal readonly JqueryRuntimeIdentity Engine = new();
        internal readonly Dictionary<string, string> Sources = [];
        internal readonly Dictionary<string, object[]> Properties = [];
        internal readonly Dictionary<string, JqueryFunctionLocation> Locations = [];
        internal readonly Dictionary<string, string> LocationIds = [];
        internal string? Patched;
        internal bool Accessor, Proxy, BadSource, MissingLocation, Navigation, FailRead, PropertyException;
        internal int ReadCalls;
        internal Harness()
        {
            Engine.CdpForTest = Call;
            Context(1, "main", true);
        }
        internal void Context(int id, string frame, bool isDefault) => Engine.Receive("Runtime.executionContextCreated",
            JsonSerializer.Serialize(new { context = new { id, auxData = new { frameId = frame, isDefault } } }));
        internal void Script(string id, string source, int context = 1)
        {
            Sources[id] = source;
            Engine.Receive("Debugger.scriptParsed", JsonSerializer.Serialize(new { scriptId = id, executionContextId = context, hash = JqueryRuntimeIdentity.Sha(source), url = "PRIVATE_URL_SENTINEL" }));
        }
        internal void Bind(string source, string? migrate = null)
        {
            var catalog = JqueryRuntimeCatalog.Load();
            var jquery = catalog.Entries.Single(e => e.Distribution == "jquery" && e.Sha256 == JqueryRuntimeIdentity.Sha(source));
            var m = migrate is null ? null : catalog.Entries.Single(e => e.Distribution == "jquery-migrate" && e.Sha256 == JqueryRuntimeIdentity.Sha(migrate));
            var binding = catalog.Bindings.Single(b => b.Jquery == jquery.Id && b.Migrate == m?.Id);
            foreach (var (name, loc) in new[] { ("on", binding.On!), ("add", binding.Add!), ("dispatch", binding.Dispatch!) })
            {
                Locations[name] = loc;
                LocationIds[name] = loc.ScriptHash == jquery.Sha256 ? "jq" : "migrate";
            }
            object Value(string name, string type = "object") => new { name, value = new { type, objectId = name } };
            Properties["global"] = [Value("jQuery", "function"), Value("$", "function")];
            Properties["jQuery"] = [Value("fn"), Value("event")];
            Properties["fn"] = [Value("on", "function")];
            Properties["event"] = [Value("add", "function"), Value("dispatch", "function")];
        }
        private Task<string> Call(string method, string json)
        {
            using var doc = JsonDocument.Parse(json);
            var p = doc.RootElement;
            object result;
            switch (method)
            {
                case "Page.getFrameTree": result = new { frameTree = new { frame = new { id = "main" } } }; break;
                case "Runtime.evaluate": result = new { result = new { type = "object", objectId = "global" } }; break;
                case "Runtime.releaseObjectGroup": result = new { }; break;
                case "Debugger.getScriptSource":
                    ReadCalls++;
                    if (FailRead) throw new InvalidOperationException();
                    result = new { scriptSource = Sources[p.GetProperty("scriptId").GetString()!] + (BadSource ? " " : "") }; break;
                case "Runtime.getProperties":
                    var id = p.GetProperty("objectId").GetString()!;
                    if (Navigation) { Navigation = false; Engine.Receive("Runtime.executionContextsCleared", "{}"); }
                    if (id == "fn" && Accessor) result = new { result = new object[] { new { name = "on", get = new { type = "function", objectId = "getter" } } } };
                    else if (id == "fn" && Proxy) result = new { result = new object[] { new { name = "on", value = new { type = "function", subtype = "proxy", objectId = "on" } } } };
                    else if (Locations.TryGetValue(id, out var loc)) result = new { result = Array.Empty<object>(), exceptionDetails = PropertyException ? new { text = "PRIVATE_CDP_ERROR" } : null, internalProperties = MissingLocation ? Array.Empty<object>() : new object[] {
                        new { name = "[[FunctionLocation]]", value = new { type = "object", value = new { scriptId = Patched == id ? "app" : LocationIds[id], lineNumber = loc.LineNumber, columnNumber = loc.ColumnNumber } } } } };
                    else result = new { result = Properties.GetValueOrDefault(id, []) };
                    break;
                default: throw new InvalidOperationException("UNEXPECTED_CDP_METHOD");
            }
            return Task.FromResult(JsonSerializer.Serialize(result, new JsonSerializerOptions { DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull }));
        }
        public void Dispose() => Engine.Dispose();
    }

    private static async Task RunAsync(TestLog log)
    {
        log.Section("[JQ runtime host] identity only / OBSERVED");
        var jquery = Resource("jquery-3.7.1.min.js");
        var slim = Resource("jq-runtime-slim.js");
        var migrate = Resource("jq-runtime-migrate.js");
        var wrong = 0;
        async Task Judge(string name, Harness h, string expected)
        {
            using (h)
            {
                var e = await h.Engine.ObserveAsync();
                var json = JsonSerializer.Serialize(e);
                if (json.Contains("CONFIRMED", StringComparison.Ordinal)) wrong++;
                log.Check(e.State == expected && e.Observation == "OBSERVED", name, e.State);
                log.Check(!json.Contains("PRIVATE_URL_SENTINEL", StringComparison.Ordinal) && !json.Contains("scriptId", StringComparison.Ordinal) &&
                    !json.Contains("jquery@", StringComparison.Ordinal) && !json.Contains("function(", StringComparison.Ordinal), name + " privacy");
            }
        }
        Harness Exact(string source, string? m = null)
        {
            var h = new Harness(); h.Bind(source, m); h.Script("jq", source);
            if (m is not null) h.Script("migrate", m);
            return h;
        }
        await Judge("exact M2 3.7.1", Exact(jquery), "MATCH_OFFICIAL");
        await Judge("catalog 3.6.4 slim", Exact(slim), "MATCH_OFFICIAL");
        var ambiguous = new Harness(); ambiguous.Script("jq", Resource("jq-runtime-ambiguous-slim.js"));
        await Judge("identical bytes shared by seven catalog ids", ambiguous, "UNKNOWN");
        await Judge("3.7.1 + migrate 3.0.0 tuple", Exact(jquery, migrate), "MATCH_OFFICIAL");
        var crlf = Exact(jquery); crlf.Script("jq", jquery); // Debugger replay does not create a second instance.
        await Judge("Debugger replay same script id", crlf, "MATCH_OFFICIAL");
        var windows = new Harness(); windows.Bind(jquery); windows.Script("jq", jquery.Replace("\n", "\r\n", StringComparison.Ordinal));
        var windowsEvidence = await windows.Engine.ObserveAsync();
        log.Check(windowsEvidence.Scripts.Single().Match.EndsWith("_CRLF", StringComparison.Ordinal), "CRLF enum parity");
        await Judge("CRLF exact normalized identity", windows, "MATCH_OFFICIAL");
        var bom = new Harness(); bom.Bind(jquery); bom.Script("jq", "\uFEFF" + jquery);
        await Judge("one BOM normalized LF digest only stays unknown without CRLF", bom, "UNKNOWN");
        var changed = new Harness(); changed.Script("jq", jquery + " "); await Judge("one changed byte", changed, "UNKNOWN");
        var bundle = new Harness(); bundle.Script("jq", jquery + "\nwindow.app=true;"); await Judge("jquery + app bundle", bundle, "UNKNOWN");
        foreach (var name in new[] { "on", "add", "dispatch" })
        {
            var patch = Exact(jquery); patch.Script("app", "function wrapper(){}"); patch.Patched = name;
            await Judge(name + " function wrapper", patch, "PATCHED");
        }
        var getter = Exact(jquery); getter.Accessor = true; await Judge("on accessor is not invoked", getter, "PATCHED");
        var proxy = Exact(jquery); proxy.Proxy = true; await Judge("on proxy unsupported", proxy, "PATCHED");
        var absent = Exact(jquery); absent.MissingLocation = true; await Judge("missing FunctionLocation", absent, "PATCHED");
        var propertyError = Exact(jquery); propertyError.PropertyException = true; await Judge("FunctionLocation response exception", propertyError, "PATCHED");
        var wrongColumn = Exact(jquery); wrongColumn.Locations["on"] = wrongColumn.Locations["on"] with { ColumnNumber = wrongColumn.Locations["on"].ColumnNumber + 1 };
        await Judge("same script wrong column", wrongColumn, "PATCHED");
        var multi = Exact(jquery); multi.Script("jq2", jquery); await Judge("two loads even after noConflict", multi, "MULTIPLE_INSTANCES");
        var mixed = Exact(jquery); mixed.Script("jq2", slim); await Judge("two different jquery versions", mixed, "MULTIPLE_INSTANCES");
        var migrateOnly = new Harness(); migrateOnly.Script("migrate", migrate); await Judge("migrate without jquery", migrateOnly, "UNKNOWN");
        var migrateTwice = Exact(jquery, migrate); migrateTwice.Script("migrate2", migrate); await Judge("ambiguous migrate tuple", migrateTwice, "UNKNOWN");
        var missingGlobal = Exact(jquery); missingGlobal.Properties["global"] = []; await Judge("no global alias after noConflict", missingGlobal, "UNKNOWN");
        var frame = Exact(jquery); frame.Context(2, "child", true); frame.Script("jq2", slim, 2); await Judge("child frame isolated", frame, "MATCH_OFFICIAL");
        var world = Exact(jquery); world.Context(2, "main", false); world.Script("jq2", slim, 2); await Judge("isolated world ignored", world, "MATCH_OFFICIAL");
        var mismatch = new Harness { BadSource = true }; mismatch.Script("jq", jquery); await Judge("CDP source/report mismatch", mismatch, "UNKNOWN");
        var readFail = new Harness { FailRead = true }; readFail.Script("jq", jquery); await Judge("source read failure", readFail, "UNKNOWN");
        var conflicting = Exact(jquery); conflicting.Script("jq", slim); await Judge("script id hash conflict", conflicting, "UNKNOWN");
        var conflictingContext = Exact(jquery); conflictingContext.Context(2, "child", true); conflictingContext.Script("jq", jquery, 2);
        await Judge("script id context conflict", conflictingContext, "UNKNOWN");
        var edited = Exact(jquery); edited.Engine.Receive("Debugger.scriptParsed", JsonSerializer.Serialize(new { scriptId = "jq", executionContextId = 1, hash = JqueryRuntimeIdentity.Sha(jquery), isLiveEdit = true }));
        await Judge("live edit same digest fails closed", edited, "UNKNOWN");
        var destroyed = Exact(jquery); destroyed.Engine.Receive("Runtime.executionContextDestroyed", "{\"executionContextId\":1}");
        await Judge("destroyed execution context", destroyed, "UNKNOWN");
        var navigation = Exact(jquery); navigation.Navigation = true; await Judge("navigation during function inspection", navigation, "UNKNOWN");
        var stale = Exact(jquery); var epoch = stale.Engine.Epoch; stale.Engine.Receive("Runtime.executionContextsCleared", "{}"); stale.Context(1, "main", true); stale.Script("jq", jquery);
        log.Check((await stale.Engine.ObserveAsync(epoch)).State == "UNKNOWN", "old arm epoch fails closed"); stale.Dispose();
        var malformed = new Harness(); malformed.Engine.Receive("Debugger.scriptParsed", "{}"); await Judge("malformed receiver", malformed, "UNKNOWN");
        log.Check(wrong == 0, "JQ_RUNTIME_WRONG_CONFIRMED=0");
        var execution = ExecutionProvenance.Unavailable("TEST") with { JqueryIdentity = new("MATCH_OFFICIAL", []) };
        log.Check(execution.JQueryDispatch == "UNVERIFIED" && execution.ApplicationHandler == "UNVERIFIED" && execution.SourceAuthority == "UNVERIFIED", "identity does not upgrade A2 decisions");
    }
}
