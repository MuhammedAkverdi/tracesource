using System.Text.Json;
using System.Text.Json.Nodes;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// Integrated V12.7 R2 Host composition matrix. It exercises only existing frozen production
/// code (PilotTraceResultBuilder.BuildCurrent, InteractionReport, EvidenceView) and proves that
/// no engine upgrades another: every engine keeps its own status, a static graph never proves
/// execution, and a stopped static tail never hides or is hidden by a sound interaction bridge.
/// </summary>
internal static class IntegratedAcceptanceTests
{
    public static void Run(TestLog log)
    {
        log.Section("[Integrated R2] composition: no engine upgrades another");
        using var document = JsonDocument.Parse(SyntheticTraceServer.A6NetworkCausality());
        var snapshot = document.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        var set = NetworkCausalitySet.Parse(document.RootElement, snapshot);
        var site = set.Callsites.First(item => item.Support == "SUPPORTED" && item.Method == "GET");
        const string arm = "0123456789abcdef0123456789abcdef";
        const string generation = "0123456789abcdef0123456789abcdef:0";
        var operation = new NetworkOperation(arm + ":1", 1, 1, NetworkStatus.Confirmed, site.Id, site.Method, site.Route);
        var network = new NetworkCausalityEvidence("CONFIRMED", NetworkStatus.Confirmed, arm, generation, [operation]);
        var browser = new BrowserCdpEvidence("CONFIRMED", BrowserCdpStatus.Verified, arm, generation, 1, [new(operation.OperationId, site.Id, BrowserCdpStatus.Verified, "opaque")]);
        LiveSourceAuthorityEvidence Live(string status, string? interaction = arm) => new(status == LiveSourceStatus.Verified ? "CONFIRMED" : "UNVERIFIED", status, interaction,
            "A8-OWN-GENERATION", snapshot, null, 1,
            [new("A6_OPERATION", operation.OperationId, site.Id, site.Repository, site.Path, site.FileSha256, "TRACKED_CLEAN", site.ServedSha256, "opaque", status)]);
        var verifiedLive = Live(LiveSourceStatus.Verified);
        var current = new InteractionOutcome(InteractionOutcome.Captured, "button", new string('f', 64), null, NetworkCausality: network, BrowserCdp: browser, LiveSource: verifiedLive);

        var anchor = new JsonObject { ["authorityKind"] = "LOCAL_WORKTREE_SNAPSHOT", ["commitHash"] = null, ["snapshotSha256"] = snapshot,
            ["file"] = site.Path, ["sourceSha256"] = site.FileSha256, ["line"] = site.Line, ["column"] = site.Column };
        const string key = "js_http:test:exact:GET:/api/history";
        JsonObject Body(string level, string? reason, params string[] tail)
        {
            var http = new JsonObject { ["type"] = "HTTP", ["verificationState"] = "CONFIRMED", ["evidenceKey"] = key, ["repoId"] = site.Repository,
                ["method"] = site.Method, ["pathname"] = site.Route, ["sourceAnchor"] = anchor.DeepClone() };
            var nodes = new JsonArray(http);
            var edges = new JsonArray();
            foreach (var type in tail)
            {
                nodes.Add(new JsonObject { ["type"] = type, ["verificationState"] = "CONFIRMED", ["file"] = "Web/" + type + ".cs", ["line"] = 3, ["column"] = 5,
                    ["identity"] = "id:" + type, ["name"] = "Bank." + type });
                edges.Add(new JsonObject { ["type"] = type == "TABLE" ? "READS" : "CALLS", ["verificationState"] = "CONFIRMED" });
            }
            var consumer = new JsonObject { ["repoId"] = site.Repository, ["evidenceKey"] = key, ["sourceAnchor"] = anchor.DeepClone(),
                ["httpMethod"] = site.Method, ["path"] = site.Route };
            var graph = new JsonObject { ["level"] = level, ["stopReason"] = reason, ["nodes"] = nodes, ["edges"] = edges };
            return new JsonObject { ["schemaVersion"] = "trace.pilot.backend-interaction/1", ["snapshotSha256"] = snapshot, ["callsiteId"] = site.Id,
                ["matchCount"] = 1, ["candidates"] = new JsonArray(new JsonObject { ["consumer"] = consumer, ["graph"] = graph }) };
        }
        var table = Body("TABLE", null, "CONTROLLER", "SERVICE", "REPOSITORY", "TABLE");
        var stopped = Body("TRACE_STOPPED", "HTTP_CONTROLLER_LINK_UNVERIFIED");
        var deeper = Body("TRACE_STOPPED", "DYNAMIC_SQL_UNVERIFIED", "CONTROLLER", "SERVICE");
        TraceResult Build(JsonObject body, InteractionOutcome outcome, bool ready = true) =>
            PilotTraceResultBuilder.BuildCurrent(JsonSerializer.SerializeToElement(body), outcome, set, ready);
        bool Attached(TraceResult result) => result.Nodes.Any(item => Js.AsString(Js.Get(item, "type")) == "HTTP");
        bool Bridge(TraceResult result) => result.Nodes.Count > 0 &&
            (Js.AsString(Js.Get(result.Nodes[0], "name")) ?? string.Empty).StartsWith(BackendInteractionStatus.Confirmed, StringComparison.Ordinal);
        string State(TraceResult result, int index) => result.Nodes[index].GetProperty("verificationState").GetString()!;
        string[] Types(TraceResult result) => result.Nodes.Select(item => Js.AsString(Js.Get(item, "type"))!).ToArray();
        IReadOnlyList<EvidenceCard> Cards(TraceResult result) => EvidenceView.Build(result, "a", null).Cards;
        var wrong = 0; var missed = 0;
        void Expect(bool condition, string name, bool isWrong)
        {
            if (!condition) { if (isWrong) wrong++; else missed++; }
            log.Check(condition, name);
        }

        // ---- supported positive: every engine separate, exact interaction bridge, exact static tail
        var positive = Build(table, current);
        Expect(Bridge(positive) && Types(positive).SequenceEqual(["BACKEND_INTERACTION", "A7_BROWSER_VERIFICATION", "A8_LIVE_SOURCE", "HTTP", "CONTROLLER", "SERVICE", "REPOSITORY", "TABLE"]) &&
            State(positive, 1) == "CONFIRMED" && State(positive, 2) == "CONFIRMED", "R2 positive: bridge, A7, A8 and exact TABLE tail all present as separate facts", false);
        Expect(positive.Level == "UNVERIFIED", "R2 positive: integrated level never all-green while UI/template authority is deferred", true);

        // ---- A7 never repairs A6, and A6 never absorbs A7: every A7 refusal stays visible
        foreach (var reason in new[] { BrowserCdpStatus.Ambiguous, BrowserCdpStatus.Multiplicity, BrowserCdpStatus.InitiatorAmbiguous, BrowserCdpStatus.InitiatorIncomplete,
            BrowserCdpStatus.NotObserved, BrowserCdpStatus.Limit, BrowserCdpStatus.Unavailable, BrowserCdpStatus.Generation, BrowserCdpStatus.Frame, BrowserCdpStatus.Method,
            BrowserCdpStatus.Route, BrowserCdpStatus.Origin, BrowserCdpStatus.A6ClaimRequired, BrowserCdpStatus.NoOperation })
        {
            var a7 = current with { BrowserCdp = new BrowserCdpEvidence("UNVERIFIED", reason, arm, generation, 2, [new(operation.OperationId, site.Id, reason, null)]) };
            var result = Build(table, a7);
            Expect(Bridge(result) && State(result, 1) == "UNVERIFIED" && State(result, 2) == "CONFIRMED" && result.Level == "UNVERIFIED" && Types(result).Contains("TABLE"),
                "A7 " + reason + ": A6 bridge + A8 + static TABLE stay, A7 stays UNVERIFIED, nothing becomes all-green", true);
            Expect(InteractionReport.Evaluate(a7).BrowserCdp == "UNVERIFIED" && InteractionReport.Evaluate(a7).NetworkCausality == "CONFIRMED",
                "A7 " + reason + ": report keeps A6 CONFIRMED and A7 UNVERIFIED separate", true);
        }

        // ---- A8 never repairs A6 and a backend success never hides an A8 failure (source mismatch, live edit, ...)
        foreach (var reason in new[] { LiveSourceStatus.HashMismatch, LiveSourceStatus.AnchorMismatch, LiveSourceStatus.NotObserved, LiveSourceStatus.Ambiguous, LiveSourceStatus.UrlMismatch,
            LiveSourceStatus.Frame, LiveSourceStatus.Generation, LiveSourceStatus.Dynamic, LiveSourceStatus.Transform, LiveSourceStatus.KindUnsupported, LiveSourceStatus.Limit,
            LiveSourceStatus.Unavailable, LiveSourceStatus.LiveEdit, LiveSourceStatus.ReadFailed, LiveSourceStatus.SnapshotRequired, LiveSourceStatus.ClaimRequired })
        {
            var a8 = current with { LiveSource = Live(reason) };
            foreach (var (name, body) in new[] { ("TABLE", table), ("stopped", stopped), ("dynamic SQL", deeper) })
            {
                var result = Build(body, a8);
                Expect(Bridge(result) && State(result, 1) == "CONFIRMED" && State(result, 2) == "UNVERIFIED" && result.Level == "UNVERIFIED",
                    "A8 " + reason + " + static " + name + " tail: A8 stays UNVERIFIED, bridge/A7 unchanged, never all-green", true);
            }
        }

        // ---- the static graph never proves execution; a stolen/known traceId is only a lookup key
        foreach (var (name, outcome) in new (string, InteractionOutcome)[]
        {
            ("no A6 evidence at all", current with { NetworkCausality = NetworkCausalityEvidence.Unavailable(NetworkStatus.Operation) }),
            ("A6 operation unobserved", current with { NetworkCausality = NetworkCausalityEvidence.Unavailable(NetworkStatus.NoObservedOperation) }),
            ("A6 evidence limit (bound)", current with { NetworkCausality = NetworkCausalityEvidence.Unavailable(NetworkStatus.Limit) }),
            ("A6 gap", current with { NetworkCausality = NetworkCausalityEvidence.Unavailable(NetworkStatus.Gap) }),
            ("A6 receipt missing", current with { NetworkCausality = NetworkCausalityEvidence.Unavailable(NetworkStatus.Receipt) }),
            ("A6 unsupported (dynamic route/method/async)", current with { NetworkCausality = network with { State = "UNVERIFIED", Operations = [operation with { Status = NetworkStatus.Unsupported }] } }),
            ("A6 route unverified", current with { NetworkCausality = network with { State = "UNVERIFIED", Operations = [operation with { Status = NetworkStatus.Route }] } })
        })
            foreach (var (shape, body) in new[] { ("TABLE", table), ("stopped", stopped) })
            {
                // A7 and A8 alone (even VERIFIED) cannot replace A6; a perfect static graph cannot either.
                var result = Build(body, outcome);
                Expect(!Attached(result) && !Bridge(result) && result.StopReason == BackendInteractionStatus.NoEffect, "R1 regression / " + name + " + " + shape + " static graph: NO_BACKEND_EFFECT_PROVEN, zero backend cards", true);
            }
        // A7/A8 failing and A6 refused: still no backend, and stated reasons stay about A6.
        var onlyBrowser = current with { NetworkCausality = NetworkCausalityEvidence.Unavailable(NetworkStatus.Operation), LiveSource = Live(LiveSourceStatus.Unavailable) };
        Expect(!Attached(Build(table, onlyBrowser)), "A6 refused + A8 unavailable: no backend chain", true);

        // ---- F-01 in composition: the bridge and the stopped static tail are separate facts
        var stoppedResult = Build(stopped, current);
        Expect(Bridge(stoppedResult) && stoppedResult.StaticGraphLevel == "TRACE_STOPPED" && stoppedResult.StaticStopReason == "HTTP_CONTROLLER_LINK_UNVERIFIED" &&
            Cards(stoppedResult).Any(card => card.Type == "STATIC BACKEND CHAIN" && card.State == "STOPPED" && card.Content == "TRACE_STOPPED / HTTP_CONTROLLER_LINK_UNVERIFIED") &&
            BackendInteractionBinding.DescribeStatic(stoppedResult) == "BACKEND INTERACTION: CONFIRMED | STATIC BACKEND CHAIN: TRACE_STOPPED / HTTP_CONTROLLER_LINK_UNVERIFIED",
            "F-01: sound bridge CONFIRMED and static TRACE_STOPPED / exact reason both visible", true);
        Expect(!Types(stoppedResult).Contains("CONTROLLER") && !Types(stoppedResult).Contains("TABLE") && stoppedResult.Level == "UNVERIFIED",
            "F-01: a stopped static tail is never a TABLE and never a green chain", true);
        var deeperResult = Build(deeper, current);
        Expect(Bridge(deeperResult) && Types(deeperResult).Skip(3).SequenceEqual(["HTTP", "CONTROLLER", "SERVICE"]) && deeperResult.StaticStopReason == "DYNAMIC_SQL_UNVERIFIED" &&
            !Types(deeperResult).Contains("REPOSITORY") && !Types(deeperResult).Contains("ENTITY") && !Types(deeperResult).Contains("TABLE"),
            "downstream stop keeps the proven prefix and exact reason, fabricates no REPOSITORY/ENTITY/TABLE", true);
        // Both directions at once: stopped tail + A7 ambiguity + A8 mismatch keep three separate refusals.
        var compound = current with { BrowserCdp = new BrowserCdpEvidence("UNVERIFIED", BrowserCdpStatus.Ambiguous, arm, generation, 3, [new(operation.OperationId, site.Id, BrowserCdpStatus.Ambiguous, null)]),
            LiveSource = Live(LiveSourceStatus.HashMismatch) };
        var compoundResult = Build(stopped, compound);
        Expect(Bridge(compoundResult) && State(compoundResult, 1) == "UNVERIFIED" && State(compoundResult, 2) == "UNVERIFIED" && compoundResult.StaticStopReason == "HTTP_CONTROLLER_LINK_UNVERIFIED" &&
            BackendInteractionBinding.DescribeStatic(compoundResult).Contains("TRACE_STOPPED / HTTP_CONTROLLER_LINK_UNVERIFIED", StringComparison.Ordinal), "stopped tail + A7 ambiguity + A8 mismatch: bridge, three refusals, exact stop reason all visible", true);

        // ---- stale authority: A7/A8 of another arm / document cannot be borrowed
        var staleA7 = current with { BrowserCdp = browser with { InteractionId = "trace-arm-previous" } };
        Expect(State(Build(table, staleA7), 1) == "UNVERIFIED", "stale A7 (previous arm) never verifies the current operation", true);
        var staleA8 = current with { LiveSource = Live(LiveSourceStatus.Verified, "trace-arm-previous") };
        Expect(State(Build(table, staleA8), 2) == "UNVERIFIED", "stale A8 (previous arm/document) never verifies the current operation", true);
        var otherOperation = current with { BrowserCdp = browser with { Verifications = [browser.Verifications[0] with { OperationId = "trace-arm-previous:1" }] } };
        Expect(State(Build(table, otherOperation), 1) == "UNVERIFIED", "A7 verification of another operation id never verifies the current operation", true);
        Expect(!Attached(Build(table, current, ready: false)), "registry no longer current: no backend chain", true);
        Expect(!Attached(Build(table, current with { NetworkCausality = network with { InteractionId = "trace-arm-previous" } })), "A6 operation of another arm: no backend chain", true);

        // ---- exact callsite / identity: method/path and a perfect lookalike are not identity
        var other = (JsonObject)table.DeepClone();
        other["candidates"]![0]!["consumer"]!["sourceAnchor"]!["line"] = site.Line + 1;
        other["candidates"]![0]!["graph"]!["nodes"]![0]!["sourceAnchor"]!["line"] = site.Line + 1;
        Expect(!Attached(Build(other, current)), "same method/route static consumer at another callsite never attaches", true);
        var similar = (JsonObject)table.DeepClone();
        similar["candidates"]![0]!["consumer"]!["path"] = site.Route + "-archive";
        Expect(!Attached(Build(similar, current)), "a similar route/name never attaches (no nearest match)", true);

        // ---- A3/A4/A5 are not repaired by any downstream proof
        var report = InteractionReport.Evaluate(current);
        Expect(report.NetworkCausality == "CONFIRMED" && report.BrowserCdp == "CONFIRMED" && report.LiveSource == "CONFIRMED" &&
            report.TemplateBinding == "UNVERIFIED" && report.DynamicAttribute == "UNVERIFIED" && report.DynamicDom == "UNVERIFIED",
            "A6/A7/A8 CONFIRMED never upgrades A3/A4/A5 (they stay UNVERIFIED)", true);
        var text = InteractionReport.Describe(current);
        Expect(text.Contains("TEMPLATE BINDING (A3): UNVERIFIED", StringComparison.Ordinal) && text.Contains("DYNAMIC ATTRIBUTE (A4): UNVERIFIED", StringComparison.Ordinal) &&
            text.Contains("DYNAMIC DOM (A5): UNVERIFIED", StringComparison.Ordinal) && text.Contains("NETWORK CAUSALITY (A6): CONFIRMED", StringComparison.Ordinal),
            "the visible report shows each engine on its own line", true);
        Expect(Build(table, current).Level == "UNVERIFIED" && Build(table, current).StopReason == "UNVERIFIED_INTEGRATED_A7_A8_REQUIRED" ||
            Build(table, current).StopReason == "UI_SOURCE_AUTHORITY_UNVERIFIED", "result reason keeps UI/template authority outstanding", true);
        var before = current;
        _ = Build(table, current);
        Expect(ReferenceEquals(before.NetworkCausality, current.NetworkCausality) && ReferenceEquals(before.BrowserCdp, current.BrowserCdp) && ReferenceEquals(before.LiveSource, current.LiveSource) &&
            current.NetworkCausality!.Operations.Count == 1, "building the backend result never rewrites a predecessor engine result", true);

        // ---- supported positive remains reachable after every negative (no sticky state)
        var again = Build(table, current);
        Expect(Bridge(again) && Types(again).Contains("TABLE"), "supported positive still closes after the negative matrix", false);
        log.Check(wrong == 0 && missed == 0, "integrated host oracles");
        ConsoleHost.WriteLine("INTEGRATED_WRONG_CONFIRMED=" + wrong);
        ConsoleHost.WriteLine("INTEGRATED_EXPECTED_SUPPORTED_MISSED=" + missed);
    }
}
