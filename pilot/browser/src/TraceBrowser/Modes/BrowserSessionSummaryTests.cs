using System.Diagnostics;
using System.Reflection;
using System.Text.Json;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

internal static class BrowserSessionSummaryTests
{
    public static void Run(TestLog log)
    {
        log.Section("[Session summary] privacy, product decisions and logging failures");
        ControllerCardTests(log);
        const string privateMarker = "PRIVATE_FIXTURE_URL_SELECTOR_BODY_PATH_TEXT";
        var outcome = new InteractionOutcome(InteractionOutcome.Observed, privateMarker, privateMarker, privateMarker,
            Binding: privateMarker, TargetPath: privateMarker, InteractionKind: "click");
        var result = Result("CONTROLLER", "CONFIRMED", privateMarker);
        var view = EvidenceView.Build(result, privateMarker, privateMarker);
        using var row = Row(outcome, view, result);
        var allowed = new[] { "schema", "seq", "interactionKind", "deepestConfirmedLink", "firstStop", "durationMs" };
        log.Check(row.RootElement.EnumerateObject().Select(p => p.Name).Order().SequenceEqual(allowed.Order()),
            "exact six-field allow-list, no arbitrary product payload");
        log.Check(!row.RootElement.GetRawText().Contains(privateMarker, StringComparison.Ordinal),
            "private fixture marker in every input stays out of summary");
        log.Check(row.RootElement.GetProperty("schema").GetString() == BrowserSessionSummary.Schema &&
            row.RootElement.GetProperty("seq").GetInt32() == 1 && row.RootElement.GetProperty("durationMs").GetInt32() == 17,
            "versioned schema and integer metrics");
        log.Check(row.RootElement.GetProperty("firstStop").EnumerateObject().Select(p => p.Name).Order()
            .SequenceEqual(new[] { "code", "engine" }), "stop has only engine and code");

        var wrong = 0;
        foreach (var (type, depth) in new[] { ("UI_ELEMENT", "UI"), ("UI_SOURCE", "UI_SOURCE"), ("CONTROLLER", "CONTROLLER"),
            ("SERVICE", "SERVICE"), ("REPOSITORY", "REPOSITORY"), ("TABLE", "TABLE") })
        {
            var product = Result(type, "CONFIRMED", privateMarker);
            using var positive = Row(outcome, EvidenceView.Build(product, null, null), product);
            log.Check(positive.RootElement.GetProperty("deepestConfirmedLink").GetString() == depth, "confirmed product card: " + type);
            foreach (var state in new[] { "UNVERIFIED", "STOPPED", "TRACE_STOPPED", "confirmed" })
            {
                var rejected = Result(type, state, "CONFIRMED TABLE " + privateMarker);
                using var negative = Row(outcome, EvidenceView.Build(rejected, null, null), rejected);
                var observed = negative.RootElement.GetProperty("deepestConfirmedLink").GetString();
                if (observed != "NONE") wrong++;
                log.Check(observed == "NONE", "unconfirmed card cannot increase depth: " + type + "/" + state);
            }
        }
        foreach (var type in new[] { "HTTP", "ENTITY", "TEMPLATE BINDING", "TABLE " + privateMarker, "UNKNOWN" })
        {
            var rejected = Result(type, "CONFIRMED", "TABLE CONFIRMED " + privateMarker);
            using var negative = Row(outcome, EvidenceView.Build(rejected, null, null), rejected);
            var depth = negative.RootElement.GetProperty("deepestConfirmedLink").GetString();
            if (depth != "NONE") wrong++;
            log.Check(depth == "NONE", "only mapped card types count: " + type.Split(' ')[0]);
        }
        var edgesOnly = new EvidenceView { MetaTag = privateMarker, MetaId = privateMarker, MetaCommit = privateMarker,
            StatusLevel = "CONFIRMED", StatusReason = privateMarker,
            Cards = [new EvidenceCard { Kind = "edge", Type = "TABLE", State = "CONFIRMED", Content = privateMarker }] };
        using var edgeRow = Row(outcome, edgesOnly, result);
        log.Check(edgeRow.RootElement.GetProperty("deepestConfirmedLink").GetString() == "NONE", "edge and view-level CONFIRMED do not promote a node");
        var lower = Result("UI_ELEMENT", "CONFIRMED", privateMarker);
        var mixed = EvidenceView.Build(lower, null, null).Cards.Concat(EvidenceView.Build(Result("TABLE", "UNVERIFIED", privateMarker), null, null).Cards).ToArray();
        using var mixedRow = Row(outcome, withCards(mixed), lower);
        log.Check(mixedRow.RootElement.GetProperty("deepestConfirmedLink").GetString() == "UI", "unverified deeper card preserves confirmed lower card");
        using var unrendered = JsonDocument.Parse(BrowserSessionSummary.Serialize(1, outcome, null, null, 17));
        log.Check(unrendered.RootElement.GetProperty("deepestConfirmedLink").GetString() == "NONE" &&
            unrendered.RootElement.GetProperty("firstStop").GetProperty("engine").GetString() == "UNKNOWN" &&
            unrendered.RootElement.GetProperty("firstStop").GetProperty("code").GetString() == BrowserSessionSummary.UnknownCode,
            "superseded or locked completion cannot borrow a confirmed view or invent a cause");

        foreach (var kind in new[] { "click", "submit", "change", "key", "navigate", "other" })
            log.Check(BrowserSessionSummary.NormalizeKind(kind) == kind, "interaction enum: " + kind);
        log.Check(BrowserSessionSummary.NormalizeKind("keydown") == "key" && BrowserSessionSummary.NormalizeKind(privateMarker) == "other" &&
            BrowserSessionSummary.NormalizeKind(null) == "other", "key events normalize; unknown input never leaks");

        using var schemaStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("TRACE_BROWSER.session-summary.schema.json")!;
        using var schema = JsonDocument.Parse(schemaStream);
        var catalogEntries = 0;
        foreach (var definition in schema.RootElement.GetProperty("$defs").GetProperty("stop").GetProperty("oneOf").EnumerateArray())
        {
            var properties = definition.GetProperty("properties");
            var engine = properties.GetProperty("engine").GetProperty("const").GetString()!;
            foreach (var code in properties.GetProperty("code").GetProperty("enum").EnumerateArray())
            {
                var normalized = BrowserSessionSummary.NormalizeStop(engine, code.GetString());
                catalogEntries++;
                log.Check(normalized.engine == engine && normalized.code == code.GetString(), "closed catalog entry " + catalogEntries);
            }
            foreach (var unknown in new string?[] { null, privateMarker, "UNVERIFIED_CUSTOMER_NAME", "NO_BACKEND_EFFECT_PROVEN " })
                log.Check(BrowserSessionSummary.NormalizeStop(engine, unknown).code == BrowserSessionSummary.UnknownCode,
                    "unknown code is redacted for " + engine);
        }
        log.Check(BrowserSessionSummary.NormalizeStop(privateMarker, privateMarker) == new BrowserSessionSummary.Stop("UNKNOWN", BrowserSessionSummary.UnknownCode),
            "unknown engine is redacted");

        var templateRecord = JsonSerializer.Deserialize<TemplateOriginRecord>("""{"Status":"TEMPLATE_ORIGIN_CONFIRMED"}""")!;
        var template = new TemplateOriginEvidence("EVALUATED", null, null, null, [templateRecord]);
        var execution = new ExecutionProvenance("SEALED", true, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, []);
        var network = new NetworkCausalityEvidence("CONFIRMED", NetworkStatus.Confirmed, null, null,
            [new NetworkOperation("fixture", 1, 1, NetworkStatus.Confirmed, null, null, null)]);
        var browser = new BrowserCdpEvidence("CONFIRMED", BrowserCdpStatus.Verified, null, null, 1, []);
        var live = new LiveSourceAuthorityEvidence("CONFIRMED", LiveSourceStatus.Verified, null, null, null, null, 1, []);
        var allFacts = outcome with { TemplateOrigin = template, Execution = execution, NetworkCausality = network, BrowserCdp = browser, LiveSource = live };
        var complete = Result("TABLE", "CONFIRMED", privateMarker, "TABLE");
        CheckStop(log, outcome, complete, "A3", TemplateOriginStatus.RuntimeEvidenceUnavailable);
        CheckStop(log, allFacts with { TemplateOrigin = TemplateOriginEvidence.Unavailable(privateMarker) }, complete, "A3", BrowserSessionSummary.UnknownCode);
        CheckStop(log, allFacts with { Execution = null }, complete, "A2", InteractionReport.ExecutionUnavailable);
        CheckStop(log, allFacts with { Execution = ExecutionProvenance.Unavailable(privateMarker) }, complete, "A2", BrowserSessionSummary.UnknownCode);
        CheckStop(log, allFacts with { NetworkCausality = null }, complete, "A6", NetworkStatus.Operation);
        CheckStop(log, allFacts with { BrowserCdp = null }, complete, "A7", BrowserCdpStatus.Unavailable);
        CheckStop(log, allFacts with { LiveSource = null }, complete, "A8", LiveSourceStatus.Unavailable);
        CheckStop(log, allFacts, BackendInteractionBinding.Stopped(BackendInteractionStatus.NoEffect), "BACKEND_BINDING", BackendInteractionStatus.NoEffect);
        CheckStop(log, allFacts, BackendInteractionBinding.Stopped(privateMarker), "BACKEND_BINDING", BrowserSessionSummary.UnknownCode);
        CheckStop(log, allFacts, Result("UI_ELEMENT", "UNVERIFIED", privateMarker, "UNKNOWN"), "UNKNOWN", BrowserSessionSummary.UnknownCode);
        CheckStop(log, allFacts, withStaticStop(), "BACKEND_BINDING", "HTTP_CONTROLLER_LINK_UNVERIFIED");
        using var noStop = Row(allFacts, EvidenceView.Build(complete, null, null), complete);
        log.Check(noStop.RootElement.GetProperty("firstStop").ValueKind == JsonValueKind.Null, "no decided stop is represented as null");

        var lines = new List<string>();
        var journal = new BrowserSessionJournal(lines.Add);
        var start = Stopwatch.GetTimestamp();
        journal.Append(outcome, view, result, start);
        journal.Append(outcome with { Status = InteractionOutcome.Captured }, view, result, start);
        journal.Append(outcome with { Status = InteractionOutcome.Stopped }, view, result, start);
        log.Check(lines.Count == 2 && lines.All(line => line.EndsWith('\n') && line.Count(c => c == '\n') == 1),
            "one JSONL line per Captured/Observed; stopped arms are excluded");
        using var second = JsonDocument.Parse(lines[1]);
        log.Check(second.RootElement.GetProperty("seq").GetInt32() == 2 && second.RootElement.GetProperty("durationMs").GetInt32() >= 0,
            "monotonic integer sequence and duration");
        var before = JsonSerializer.Serialize(new { outcome, view, result });
        foreach (var error in new Exception[] { new IOException(privateMarker), new UnauthorizedAccessException(privateMarker), new InvalidOperationException(privateMarker) })
        {
            var attempts = 0;
            var failing = new BrowserSessionJournal(line => { if (++attempts == 1) throw error; lines.Add(line); });
            failing.Append(outcome, view, result, start);
            failing.Append(outcome, view, result, start);
            using var recovered = JsonDocument.Parse(lines[^1]);
            log.Check(failing.FailedWrites == 1 && recovered.RootElement.GetProperty("seq").GetInt32() == 2 &&
                before == JsonSerializer.Serialize(new { outcome, view, result }), "write failure counted silently; decision unchanged; recovery: " + error.GetType().Name);
        }
        lines.Clear();
        Parallel.For(0, 24, _ => journal.Append(outcome, view, result, start));
        var seqs = lines.Select(line => { using var item = JsonDocument.Parse(line); return item.RootElement.GetProperty("seq").GetInt32(); }).ToArray();
        log.Check(seqs.SequenceEqual(Enumerable.Range(3, 24)), "concurrent appends remain whole lines in sequence order");
        DiskTests(log, outcome, view, result);
        log.Write("SESSION_SUMMARY_CATALOG_ENTRIES=" + catalogEntries);
        log.Write("WRONG_CONFIRMED=" + wrong);
        log.Check(wrong == 0, "WRONG CONFIRMED = 0 in depth rejection matrix");

        EvidenceView withCards(IReadOnlyList<EvidenceCard> cards) => new() { MetaTag = "", MetaId = "", MetaCommit = "", StatusLevel = "", StatusReason = "", Cards = cards };
        TraceResult withStaticStop() => new() { Level = complete.Level, StopReason = complete.StopReason, CommitLabel = complete.CommitLabel,
            Nodes = complete.Nodes, Edges = complete.Edges, StaticGraphLevel = "TRACE_STOPPED", StaticStopReason = "HTTP_CONTROLLER_LINK_UNVERIFIED" };
    }

    private static void DiskTests(TestLog log, InteractionOutcome outcome, EvidenceView view, TraceResult result)
    {
        var journal = new BrowserSessionJournal();
        var another = new BrowserSessionJournal();
        log.Check(Guid.TryParseExact(journal.SessionId, "N", out _) && journal.SessionId != another.SessionId, "random session identifiers");
        var directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TRACE", "pilot", "sessions", journal.SessionId);
        var file = Path.Combine(directory, "interactions.jsonl");
        try
        {
            var start = Stopwatch.GetTimestamp();
            journal.Append(outcome, view, result, start);
            log.Check(File.Exists(file) && !File.ReadAllBytes(file).Take(3).SequenceEqual(new byte[] { 0xef, 0xbb, 0xbf }), "default local-appdata JSONL path; UTF-8 without BOM");
            using (var exclusive = new FileStream(file, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
                journal.Append(outcome, view, result, start);
            journal.Append(outcome, view, result, start);
            var diskLines = File.ReadAllLines(file);
            log.Check(journal.FailedWrites == 1 && diskLines.Length == 2, "real file lock is counted silently; next append succeeds");
            using var last = JsonDocument.Parse(diskLines[^1]);
            log.Check(last.RootElement.GetProperty("seq").GetInt32() == 3, "failed append leaves an explicit sequence gap");
        }
        catch (IOException) { log.Check(false, "local-appdata disk fixture completes"); }
        finally
        {
            // Only this test's random file and empty directory; no recursive deletion.
            if (File.Exists(file)) File.Delete(file);
            if (Directory.Exists(directory)) Directory.Delete(directory);
        }
    }

    private static void CheckStop(TestLog log, InteractionOutcome outcome, TraceResult result, string engine, string code)
    {
        using var row = Row(outcome, EvidenceView.Build(result, null, null), result);
        var stop = row.RootElement.GetProperty("firstStop");
        log.Check(stop.GetProperty("engine").GetString() == engine && stop.GetProperty("code").GetString() == code,
            "first decided stop: " + engine + "/" + code);
    }

    private static JsonDocument Row(InteractionOutcome outcome, EvidenceView view, TraceResult result) =>
        JsonDocument.Parse(BrowserSessionSummary.Serialize(1, outcome, view, result, 17));

    private static void ControllerCardTests(TestLog log)
    {
        const string marker = "PRIVATE_NON_IDENTITY_PAYLOAD";
        EvidenceCard Card(string? state = "CONFIRMED", string role = "WEB", string type = "CONTROLLER", bool complete = true) =>
            EvidenceView.Build(TraceResult.FromJson(JsonSerializer.SerializeToElement(new {
                level = "CONFIRMED", nodes = new[] { new {
                    type, verificationState = state, role,
                    controller = complete ? "Bank.Web.Controllers.TransfersController" : null,
                    action = complete ? "Create" : null, httpMethod = complete ? "POST" : null,
                    file = complete ? "src/Bank.Web/Controllers/TransfersController.cs" : null,
                    content = marker, requestBody = marker, identity = marker, sourceHash = marker
                } }, edges = Array.Empty<object>()
            })), null, null).Cards.Single();
        var positive = Card();
        var fields = positive.Controller!.Value;
        log.Check(fields.EnumerateObject().Select(p => p.Name).Order().SequenceEqual(
            new[] { "action", "controller", "file", "httpMethod", "role" }), "controller card exact five-field identity schema");
        log.Check(fields.GetProperty("role").GetString() == "WEB" &&
            fields.GetProperty("controller").GetString() == "Bank.Web.Controllers.TransfersController" &&
            fields.GetProperty("action").GetString() == "Create" && fields.GetProperty("httpMethod").GetString() == "POST" &&
            fields.GetProperty("file").GetString() == "src/Bank.Web/Controllers/TransfersController.cs",
            "controller card preserves selected POST route identity");
        log.Check(!fields.GetRawText().Contains(marker, StringComparison.Ordinal), "controller metadata omits arbitrary payload and opaque identity");
        using var serialized = JsonDocument.Parse(JsonSerializer.Serialize(positive));
        log.Check(serialized.RootElement.GetProperty("controller").GetRawText() == fields.GetRawText(), "controller card Tag serializes typed metadata");
        foreach (var state in new[] { "UNVERIFIED", "TRACE_STOPPED", "UNKNOWN", "confirmed", null }) {
            var negative = Card(state);
            log.Check(negative.Controller is null, "no controller identity from unverified or inherited state: " + state);
            using var json = JsonDocument.Parse(JsonSerializer.Serialize(negative));
            log.Check(!json.RootElement.TryGetProperty("controller", out _), "unverified controller property omitted from serialized Tag");
        }
        log.Check(Card(role: "API").Controller is null && Card(type: "UI_SOURCE").Controller is null,
            "WEB controller metadata cannot be inferred for another role or node type");
        var missing = Card(complete: false).Controller!.Value;
        log.Check(missing.EnumerateObject().Where(p => p.Name != "role").All(p => p.Value.ValueKind == JsonValueKind.Null),
            "missing verified identity fields remain null");
    }

    private static TraceResult Result(string type, string state, string content, string level = "UNVERIFIED") =>
        TraceResult.FromJson(JsonSerializer.SerializeToElement(new { level, stopReason = content, commitLabel = content,
            nodes = new[] { new { type, verificationState = state, name = content, file = content, endpoint = content } }, edges = Array.Empty<object>() }));
}
