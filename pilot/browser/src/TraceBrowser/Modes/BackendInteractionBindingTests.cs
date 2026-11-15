using System.Text.Json;
using System.Text.Json.Nodes;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

internal static class BackendInteractionBindingTests
{
    public static void Run(TestLog log)
    {
        log.Section("[Backend binding] current operation / exact static source composition");
        using var document = JsonDocument.Parse(SyntheticTraceServer.A6NetworkCausality());
        var snapshot = document.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        var set = NetworkCausalitySet.Parse(document.RootElement, snapshot);
        var site = set.Callsites.First(item => item.Support == "SUPPORTED" && item.Method == "GET");
        const string arm = "0123456789abcdef0123456789abcdef";
        const string generation = "0123456789abcdef0123456789abcdef:0";
        var operation = new NetworkOperation(arm + ":1", 1, 1, NetworkStatus.Confirmed, site.Id, site.Method, site.Route);
        var network = new NetworkCausalityEvidence("CONFIRMED", NetworkStatus.Confirmed, arm, generation, [operation]);
        var outcome = new InteractionOutcome(InteractionOutcome.Captured, "button", new string('f', 64), null, NetworkCausality: network);
        var anchor = new JsonObject { ["authorityKind"] = "LOCAL_WORKTREE_SNAPSHOT", ["commitHash"] = null, ["snapshotSha256"] = snapshot,
            ["file"] = site.Path, ["sourceSha256"] = site.FileSha256, ["line"] = site.Line, ["column"] = site.Column };
        const string key = "js_http:test:exact:GET:/api/history";
        var consumer = new JsonObject { ["repoId"] = site.Repository, ["evidenceKey"] = key, ["sourceAnchor"] = anchor,
            ["httpMethod"] = site.Method, ["path"] = site.Route };
        var http = new JsonObject { ["type"] = "HTTP", ["verificationState"] = "CONFIRMED", ["evidenceKey"] = key, ["repoId"] = site.Repository,
            ["method"] = site.Method, ["pathname"] = site.Route, ["sourceAnchor"] = anchor.DeepClone() };
        var graph = new JsonObject { ["level"] = "TRACE_STOPPED", ["stopReason"] = "HTTP_CONTROLLER_LINK_UNVERIFIED", ["nodes"] = new JsonArray(http), ["edges"] = new JsonArray() };
        var body = new JsonObject { ["schemaVersion"] = "trace.pilot.backend-interaction/1", ["snapshotSha256"] = snapshot, ["callsiteId"] = site.Id,
            ["matchCount"] = 1, ["candidates"] = new JsonArray(new JsonObject { ["consumer"] = consumer, ["graph"] = graph }) };
        TraceResult Build(JsonNode? value = null, InteractionOutcome? current = null, bool ready = true) => PilotTraceResultBuilder.BuildCurrent(
            value is null ? JsonSerializer.SerializeToElement(body) : JsonSerializer.SerializeToElement(value), current ?? outcome, set, ready);
        bool Attached(TraceResult result) => result.Nodes.Any(item => Js.AsString(Js.Get(item, "type")) == "HTTP");
        var wrong = 0; var missed = 0;
        void Negative(string name, TraceResult result, string reason)
        {
            if (Attached(result)) wrong++;
            log.Check(!Attached(result) && result.StopReason == reason, name, result.StopReason);
        }
        var positive = Build();
        if (!Attached(positive)) missed++;
        log.Check(Attached(positive) && Js.AsString(Js.Get(positive.Nodes[0], "name"))!.StartsWith(BackendInteractionStatus.Confirmed, StringComparison.Ordinal),
            "exact current operation binds the exact static consumer");
        log.Check(positive.Level == "UNVERIFIED" && positive.Nodes[1].GetProperty("verificationState").GetString() == "UNVERIFIED" &&
            positive.Nodes[2].GetProperty("verificationState").GetString() == "UNVERIFIED", "A7/A8 absence never launders an all-green integrated chain");
        log.Check(InteractionReport.Evaluate(outcome).TemplateBinding == "UNVERIFIED" && InteractionReport.Evaluate(outcome).DynamicAttribute == "UNVERIFIED" &&
            InteractionReport.Evaluate(outcome).DynamicDom == "UNVERIFIED", "backend binding does not repair A3/A4/A5");
        Negative("borrowed trace ID / no A6 operation", Build(current: outcome with { NetworkCausality = NetworkCausalityEvidence.Unavailable(NetworkStatus.Operation) }), BackendInteractionStatus.NoEffect);
        foreach (var status in new[] { NetworkStatus.NoObservedOperation, NetworkStatus.Route, NetworkStatus.Unsupported, NetworkStatus.Receipt, NetworkStatus.Callsite })
            Negative("A6 unverified: " + status, Build(current: outcome with { NetworkCausality = network with { Operations = [operation with { Status = status }] } }), BackendInteractionStatus.NoEffect);
        Negative("unrelated request", Build(current: outcome with { NetworkCausality = network with { Operations = [operation with { Path = "/api/unrelated" }] } }), BackendInteractionStatus.Mismatch);
        Negative("same method/path / another callsite", Build(current: outcome with { NetworkCausality = network with { Operations = [operation with { CallsiteId = new string('e', 64) }] } }), BackendInteractionStatus.Mismatch);
        Negative("registry no longer current", Build(ready: false), BackendInteractionStatus.Required);
        Negative("stale operation instance", Build(current: outcome with { NetworkCausality = network with { InteractionId = "other-arm" } }), BackendInteractionStatus.Required);
        Negative("two distinct current operations", Build(current: outcome with { NetworkCausality = network with { Operations = [operation, operation with { OperationId = arm + ":2", Sequence = 2, CallsiteId = new string('e', 64) }] } }), BackendInteractionStatus.Ambiguous);
        Negative("same-callsite multiplicity", Build(current: outcome with { NetworkCausality = network with { Operations = [operation, operation with { OperationId = arm + ":2", Sequence = 2 }] } }), BackendInteractionStatus.Ambiguous);
        Negative("one confirmed plus unverified competitor", Build(current: outcome with { NetworkCausality = network with { Operations = [operation, operation with { Status = NetworkStatus.Route }] } }), BackendInteractionStatus.Ambiguous);
        void Tamper(string name, Action<JsonObject> mutate, string reason = BackendInteractionStatus.Mismatch)
        { var changed = (JsonObject)body.DeepClone(); mutate(changed); Negative(name, Build(changed), reason); }
        Tamper("wrong repository", b => b["candidates"]![0]!["consumer"]!["repoId"] = "other-repo");
        Tamper("wrong source path", b => b["candidates"]![0]!["consumer"]!["sourceAnchor"]!["file"] = "Web/wwwroot/js/other.js");
        Tamper("same file / wrong line", b => b["candidates"]![0]!["consumer"]!["sourceAnchor"]!["line"] = site.Line + 1);
        Tamper("same line / wrong column", b => b["candidates"]![0]!["consumer"]!["sourceAnchor"]!["column"] = site.Column + 1);
        Tamper("wrong source hash", b => b["candidates"]![0]!["consumer"]!["sourceAnchor"]!["sourceSha256"] = new string('0', 64));
        Tamper("wrong response snapshot", b => b["snapshotSha256"] = new string('0', 64));
        Tamper("wrong source snapshot", b => b["candidates"]![0]!["consumer"]!["sourceAnchor"]!["snapshotSha256"] = new string('0', 64));
        Tamper("forged HTTP anchor", b => b["candidates"]![0]!["graph"]!["nodes"]![0]!["sourceAnchor"]!["column"] = site.Column + 1);
        Tamper("forged HTTP evidence key", b => b["candidates"]![0]!["graph"]!["nodes"]![0]!["evidenceKey"] = "forged");
        Tamper("zero exact static matches", b => { b["matchCount"] = 0; b["candidates"] = new JsonArray(); }, BackendInteractionStatus.NoEffect);
        Tamper("competing static mappings", b => { b["matchCount"] = 2; b["candidates"]!.AsArray().Add(b["candidates"]![0]!.DeepClone()); }, BackendInteractionStatus.Ambiguous);
        var browser = new BrowserCdpEvidence("CONFIRMED", BrowserCdpStatus.Verified, arm, generation, 1, [new(operation.OperationId, site.Id, BrowserCdpStatus.Verified, "opaque")]);
        var live = new LiveSourceAuthorityEvidence("CONFIRMED", LiveSourceStatus.Verified, arm, "A8-OWN-GENERATION", snapshot, null, 1,
            [new("A6_OPERATION", operation.OperationId, site.Id, site.Repository, site.Path, site.FileSha256, "TRACKED_CLEAN", site.ServedSha256, "opaque", LiveSourceStatus.Verified)]);
        var checkedOutcome = outcome with { BrowserCdp = browser, LiveSource = live };
        var verified = Build(current: checkedOutcome);
        log.Check(Attached(verified) && verified.Nodes[1].GetProperty("verificationState").GetString() == "CONFIRMED" && verified.Nodes[2].GetProperty("verificationState").GetString() == "CONFIRMED" && verified.Level == "UNVERIFIED", "same A6 operation A7 / same callsite A8 separately visible, UI authority stays unverified");
        foreach (var changed in new[] { checkedOutcome with { BrowserCdp = browser with { InteractionId = "stale" } }, checkedOutcome with { BrowserCdp = browser with { Verifications = [browser.Verifications[0] with { OperationId = arm + ":2" }] } } })
            log.Check(Build(current: changed).Nodes[1].GetProperty("verificationState").GetString() == "UNVERIFIED", "another interaction/operation cannot supply A7 verification");
        foreach (var changed in new[] { checkedOutcome with { LiveSource = live with { SnapshotSha256 = new string('0', 64) } }, checkedOutcome with { LiveSource = live with { Claims = [live.Claims[0] with { CallsiteId = new string('e', 64) }] } } })
            log.Check(Build(current: changed).Nodes[2].GetProperty("verificationState").GetString() == "UNVERIFIED", "another snapshot/callsite cannot supply A8 verification");
        StaticOutcomeChecks(log, body, (value, current, ready) => Build(value, current, ready), Negative);
        log.Check(wrong == 0 && missed == 0, "independent backend attachment oracles");
        ConsoleHost.WriteLine("BACKEND_BINDING_WRONG_CONFIRMED=" + wrong);
        ConsoleHost.WriteLine("BACKEND_BINDING_EXPECTED_MISSED=" + missed);
    }

    // F-01: the bound current bridge and the static tail after the HTTP consumer are
    // separate facts. A stopped tail keeps its exact reason; TABLE stays unchanged;
    // an inconsistent or free-text outcome fails closed.
    private static void StaticOutcomeChecks(TestLog log, JsonObject body, Func<JsonNode?, InteractionOutcome?, bool, TraceResult> build,
        Action<string, TraceResult, string> negative)
    {
        JsonObject WithTail(string? level, string? reason, params string[] types)
        {
            var changed = (JsonObject)body.DeepClone();
            var graph = changed["candidates"]![0]!["graph"]!.AsObject();
            var nodes = graph["nodes"]!.AsArray();
            var edges = graph["edges"]!.AsArray();
            foreach (var type in types)
            {
                nodes.Add(new JsonObject { ["type"] = type, ["verificationState"] = "CONFIRMED", ["file"] = "Web/" + type + ".cs", ["line"] = 3, ["column"] = 5,
                    ["identity"] = "id:" + type, ["name"] = "Bank." + type });
                edges.Add(new JsonObject { ["type"] = type == "TABLE" ? "READS" : "CALLS", ["verificationState"] = "CONFIRMED" });
            }
            if (level is null) graph.Remove("level"); else graph["level"] = level;
            graph["stopReason"] = reason;
            return changed;
        }
        string Bridge(TraceResult result) => Js.AsString(Js.Get(result.Nodes[0], "name")) ?? string.Empty;
        string[] Types(TraceResult result) => result.Nodes.Select(item => Js.AsString(Js.Get(item, "type"))!).ToArray();
        IReadOnlyList<EvidenceCard> Cards(TraceResult result) => EvidenceView.Build(result, "a", null).Cards;
        bool StopCard(TraceResult result, string reason) => Cards(result).Any(card => card.Type == "STATIC BACKEND CHAIN" && card.State == "STOPPED" &&
            card.Content == "TRACE_STOPPED / " + reason);

        var httpOnly = build(null, null, true);
        log.Check(Bridge(httpOnly).StartsWith(BackendInteractionStatus.Confirmed, StringComparison.Ordinal) &&
            httpOnly.StaticGraphLevel == "TRACE_STOPPED" && httpOnly.StaticStopReason == "HTTP_CONTROLLER_LINK_UNVERIFIED" &&
            httpOnly.Level == "UNVERIFIED" && httpOnly.StopReason == "UNVERIFIED_INTEGRATED_A7_A8_REQUIRED" && Types(httpOnly)[^1] == "HTTP",
            "F-01 HTTP-only static stop: bridge CONFIRMED and static TRACE_STOPPED / HTTP_CONTROLLER_LINK_UNVERIFIED kept apart");
        log.Check(StopCard(httpOnly, "HTTP_CONTROLLER_LINK_UNVERIFIED") &&
            BackendInteractionBinding.DescribeStatic(httpOnly) == "BACKEND INTERACTION: CONFIRMED | STATIC BACKEND CHAIN: TRACE_STOPPED / HTTP_CONTROLLER_LINK_UNVERIFIED",
            "F-01 static stop reason visible in panel card and status");

        foreach (var (reason, types) in new[]
        {
            ("DOWNSTREAM_SOURCE_LINK_UNVERIFIED", new[] { "CONTROLLER" }),
            ("DOWNSTREAM_SOURCE_LINK_UNVERIFIED", new[] { "CONTROLLER", "CALLABLE" }),
            ("DYNAMIC_SQL_UNVERIFIED", new[] { "CONTROLLER", "CALLABLE", "CALLABLE" }),
            ("REPOSITORY_ENTITY_UNRESOLVED", new[] { "CONTROLLER", "SERVICE", "REPOSITORY" }),
            ("ENTITY_TABLE_MAPPING_UNRESOLVED", new[] { "CONTRACT", "CONTROLLER", "SERVICE", "REPOSITORY", "ENTITY" })
        })
        {
            var stopped = build(WithTail("TRACE_STOPPED", reason, types), null, true);
            var expected = new[] { "BACKEND_INTERACTION", "A7_BROWSER_VERIFICATION", "A8_LIVE_SOURCE", "HTTP" }.Concat(types).ToArray();
            log.Check(Bridge(stopped).StartsWith(BackendInteractionStatus.Confirmed, StringComparison.Ordinal) && Types(stopped).SequenceEqual(expected) &&
                stopped.StaticGraphLevel == "TRACE_STOPPED" && stopped.StaticStopReason == reason && StopCard(stopped, reason) && stopped.Level == "UNVERIFIED",
                "downstream static stop keeps every proven prefix node and exact reason, fabricates none: " + reason + " after " + string.Join(">", types));
        }

        var table = build(WithTail("TABLE", null, "CONTROLLER", "SERVICE", "REPOSITORY", "TABLE"), null, true);
        log.Check(Bridge(table).StartsWith(BackendInteractionStatus.Confirmed, StringComparison.Ordinal) &&
            Types(table).SequenceEqual(new[] { "BACKEND_INTERACTION", "A7_BROWSER_VERIFICATION", "A8_LIVE_SOURCE", "HTTP", "CONTROLLER", "SERVICE", "REPOSITORY", "TABLE" }) &&
            table.StaticGraphLevel == "TABLE" && table.StaticStopReason is null && table.Level == "UNVERIFIED" &&
            !Cards(table).Any(card => card.State == "STOPPED") && BackendInteractionBinding.DescribeStatic(table).Length == 0,
            "full TABLE positive unchanged: direct ADO.NET REPOSITORY -> TABLE, no ENTITY, no stop card or reason");

        foreach (var (name, level, reason, types) in new (string, string?, string?, string[])[]
        {
            ("static level missing", null, "HTTP_CONTROLLER_LINK_UNVERIFIED", []),
            ("static level unknown", "CONFIRMED", "HTTP_CONTROLLER_LINK_UNVERIFIED", []),
            ("TRACE_STOPPED without reason", "TRACE_STOPPED", null, []),
            ("TRACE_STOPPED with empty reason", "TRACE_STOPPED", "", []),
            ("free-text forged reason", "TRACE_STOPPED", "Verified by operator <b>OK</b>", ["CONTROLLER"]),
            ("lower-case forged reason", "TRACE_STOPPED", "downstream_source_link_unverified", ["CONTROLLER"]),
            ("overlong reason", "TRACE_STOPPED", new string('A', 129), ["CONTROLLER"]),
            ("controller-link stop with controller present", "TRACE_STOPPED", "HTTP_CONTROLLER_LINK_UNVERIFIED", ["CONTROLLER"]),
            ("downstream stop without controller", "TRACE_STOPPED", "DOWNSTREAM_SOURCE_LINK_UNVERIFIED", []),
            ("TRACE_STOPPED with TABLE node", "TRACE_STOPPED", "DOWNSTREAM_SOURCE_LINK_UNVERIFIED", ["CONTROLLER", "REPOSITORY", "TABLE"]),
            ("TABLE with stop reason", "TABLE", "DOWNSTREAM_SOURCE_LINK_UNVERIFIED", ["CONTROLLER", "REPOSITORY", "TABLE"]),
            ("TABLE without TABLE node", "TABLE", null, ["CONTROLLER", "REPOSITORY"]),
            ("TABLE not terminal", "TABLE", null, ["CONTROLLER", "TABLE", "REPOSITORY"]),
            ("TABLE without controller", "TABLE", null, ["TABLE"])
        })
            negative("malformed static outcome fails closed: " + name, build(WithTail(level, reason, types), null, true), BackendInteractionStatus.Required);
        var numeric = WithTail("TRACE_STOPPED", "HTTP_CONTROLLER_LINK_UNVERIFIED");
        numeric["candidates"]![0]!["graph"]!["level"] = 7;
        negative("malformed static outcome fails closed: numeric level", build(numeric, null, true), BackendInteractionStatus.Required);
        var missingReason = WithTail("TRACE_STOPPED", "HTTP_CONTROLLER_LINK_UNVERIFIED");
        missingReason["candidates"]![0]!["graph"]!.AsObject().Remove("stopReason");
        negative("malformed static outcome fails closed: stopReason absent", build(missingReason, null, true), BackendInteractionStatus.Required);

        var unbound = BackendInteractionBinding.Stopped(BackendInteractionStatus.NoEffect);
        log.Check(unbound.Level == "TRACE_STOPPED" && unbound.StaticGraphLevel is null && unbound.StaticStopReason is null &&
            BackendInteractionBinding.DescribeStatic(unbound).Length == 0 && !Cards(unbound).Any(card => card.Type == "STATIC BACKEND CHAIN"),
            "bridge not bound: no static outcome is carried, bridge refusal stays the only status");
        using var slice = JsonDocument.Parse("""{"level":"TRACE_STOPPED","stopReason":"X","staticGraphLevel":"TRACE_STOPPED","staticStopReason":"FORGED","nodes":[],"edges":[]}""");
        log.Check(TraceResult.FromJson(slice.RootElement).StaticGraphLevel is null, "slice JSON can never supply the host static outcome");
    }
}
