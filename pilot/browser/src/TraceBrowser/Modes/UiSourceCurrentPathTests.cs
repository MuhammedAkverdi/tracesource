using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>Authenticated host protocol/composition tests; native WebView2 acceptance remains a separate gate.</summary>
internal static class UiSourceCurrentPathTests
{
    private const string Doc = "0123456789abcdef0123456789abcdef";
    private sealed class MeasuredInput(string hash, bool current = true, bool foreign = false, bool allowRazor = false, string fault = "") : IUiSourceAuthorityProvider
    {
        public bool Current { get; set; } = current;
        public int Calls { get; private set; }
        public Task<UiSourceAuthorityReceipt?> VerifyAsync(UiSourceVerificationContext context)
        {
            Calls++;
            if (context.Origin.Primary?.TemplateKind != "HTML" && !allowRazor) return Task.FromResult<UiSourceAuthorityReceipt?>(null);
            if (fault == "providerThrows") throw new NotSupportedException();
            if (foreign && context.Origin.Primary is { } primary) context = context with { Origin = context.Origin with { Subjects = [primary with { RuntimeDocumentGeneration = "foreign:0" }] } };
            return Task.FromResult<UiSourceAuthorityReceipt?>(UiSourceAuthorityReceipt.DirectHtml(context, hash, "host-loader",
                () => fault == "currentThrows" ? throw new NotSupportedException() : Current));
        }
    }
    private sealed class NeverReceipt : IUiSourceAuthorityProvider
    {
        public Task<UiSourceAuthorityReceipt?> VerifyAsync(UiSourceVerificationContext context) =>
            new TaskCompletionSource<UiSourceAuthorityReceipt?>().Task;
    }
    public static void Run(TestLog log)
    {
        SourcePathProtocol(log);
        var htmlBytes = Encoding.UTF8.GetBytes(UiSourceDocumentSelfTest.Html);
        log.Check(UiSourceMvcRazorAuthority.ResponseBodyMatches(htmlBytes, htmlBytes), "G8 MVC CDP exact response bytes");
        var changedBody = htmlBytes.ToArray(); changedBody[0] ^= 1;
        log.Check(!UiSourceMvcRazorAuthority.ResponseBodyMatches(htmlBytes, changedBody) &&
            !UiSourceMvcRazorAuthority.ResponseBodyMatches(htmlBytes, [..htmlBytes, 0]), "G8 MVC CDP raw byte mismatch and suffix refused");
        log.Check(UiSourceDocumentAuthority.ParserInputHash(htmlBytes) == Convert.ToHexStringLower(SHA256.HashData(htmlBytes)), "direct parser input uses exact UTF8 bytes");
        log.Check(UiSourceDocumentAuthority.ParserInputHash([0xff]) is null, "invalid UTF8 parser input refused");
        log.Check(UiSourceDocumentAuthority.ParserInputHash([0xef, 0xbb, 0xbf, .. htmlBytes]) is null, "BOM parser normalization refused");
        log.Check(UiSourceDocumentAuthority.ParserInputHash(Encoding.UTF8.GetBytes("<meta charset=windows-1252>")) is null, "unproven document encoding refused");
        log.Check(UiSourceDocumentAuthority.ParserInputHash(new byte[4 * 1024 * 1024 + 1]) is null, "parser input size limit fails closed");
        var legacy = TraceResult.FromJson(JsonSerializer.SerializeToElement(new { level = "UNVERIFIED", nodes = new[] {
            new { type = "UI_SOURCE", verificationState = "CONFIRMED", file = "legacy.html", line = 1, column = 0 } }, edges = Array.Empty<object>() }));
        log.Check(EvidenceView.Build(legacy, null, null).Cards.Single().Source is null, "legacy source card JSON keeps golden parity shape");
        var path = Environment.GetEnvironmentVariable("TRACE_UI_SOURCE_CASES_PATH");
        if (path is null) { log.Check(false, "UI source fixture path required"); return; }
        using var input = JsonDocument.Parse(File.ReadAllText(path));
        var rows = new List<object>();
        foreach (var c in input.RootElement.GetProperty("cases").EnumerateArray())
        {
            var id = c.GetProperty("id").GetString()!;
            var attack = c.GetProperty("attack").GetString()!;
            var snapshot = input.RootElement.GetProperty("snapshot").GetString()!;
            TemplateOriginSet Parse(string property)
            {
                using var body = JsonDocument.Parse(c.GetProperty(property).GetString()!);
                return TemplateOriginSet.Parse(body.RootElement, snapshot);
            }
            var analyzed = Parse("analyzed");
            var independent = Parse("independent");
            var capability = HostCapability.CreateForTest();
            var authority = ExecutionAuthority.Create(capability, true);
            var key = authority.ArmKeyForScript;
            var ackMac = capability.Mac($"ack|{authority.ArmId}|{key}|{Doc}|0|TXCE");
            authority.AcceptAck($"ACK|{Doc}|0|TXCE|{(attack == "wrongMac" ? new string('0', 64) : ackMac)}");
            var stream = new TemplateOriginStream(authority);
            var a2 = 0; var a3 = 0;
            void A2(string text) => authority.OnMessage($"TRACEX1|{authority.ArmId}|{key}|{Doc}|0|{++a2}|{text}");
            void A3(string text) => stream.OnMessage($"TRACET1|{(attack == "replay" ? "foreign" : authority.ArmId)}|{key}|{(attack == "foreignDocument" ? "foreign" : Doc)}|0|{++a3}|{text}");
            string Attribute(string name, string value)
            {
                string Mac(string text) => Convert.ToHexStringLower(HMACSHA256.HashData(Convert.FromHexString(key), Encoding.ASCII.GetBytes(
                    Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text))))));
                return $"ATTR|0|0|{Mac("n\0" + name)}|{Mac("a\0" + name + "\0" + value)}";
            }
            A2("SENTINEL|1|1|click");
            A2($"ROOT|1|1|click|{(attack == "synthetic" ? "0" : "1")}|0|6|0|ELEMENT|button|1|1|1");
            A2($"BIND|1|1|click|{(attack == "synthetic" ? "0" : "1")}|1|1|1");
            // No handler execution is required for a native/handler-free source claim.
            if (attack == "jqueryDispatch") A2("EXEC|1|1|1|7|0|LINKED_EXACT|1|BUBBLING|ACTIVE|1|1|1");
            if (attack != "missingSeal") A2(attack == "jqueryDispatch" ? "SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED" : "SEAL|1|SEALED|0|1|0|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            A3($"BEGIN|1|1|{(attack == "occurrence" ? "2" : "1")}|RUNNING|-|{(attack == "epoch" ? "1" : "0")}|0|{(attack == "unrelatedMutation" ? "2" : "1")}");
            var flags = attack switch
            {
                "untracked" => "1100000", "moved" => "1110100", "changed" => "1110010", "limit" => "1110001",
                "repair" => "1111000", "notHtml" => "0110000", _ => "1110000"
            };
            A3($"NODE|0|button|{string.Join('|', flags.ToCharArray())}|1|42");
            A3(Attribute("id", attack == "wrongAttributes" ? "other" : "target"));
            if (attack == "unrelatedMutation") A3("NODE|1|body|1|1|1|0|0|1|0|0|43");
            if (attack != "missingEnd") A3(attack == "unrelatedMutation" ? "END|2|1" : "END|1|1");
            var execution = authority.Evaluate();
            var origin = stream.Evaluate(execution, analyzed);
            if (origin.Primary is { } raw)
            {
                var changed = attack switch
                {
                    "wrongSubject" => raw with { RuntimeNodeIdentity = "0:999" },
                    "wrongRepo" => raw with { RepositoryId = "other-repo" },
                    "forgedSpan" => raw with { StartLine = raw.StartLine + 1 },
                    "ancestor" => raw with { Level = 1 },
                    "overclaim" => raw with { RuntimeInstance = "PROVEN_DATA_ROW_42" },
                    _ => raw
                };
                origin = origin with { Subjects = [changed] };
            }
            var provider = new MeasuredInput(c.GetProperty("hash").GetString()!, foreign: attack == "foreignReceipt", allowRazor: attack == "fakeRazorReceipt", fault: attack);
            IUiSourceAuthorityProvider? chosen = attack == "noAuthority" ? null : attack == "providerTimeout" ? new NeverReceipt() : provider;
            var inputStream = attack == "foreignStream" ? new TemplateOriginStream(ExecutionAuthority.Create(HostCapability.CreateForTest(), true)) : stream;
            var decision = UiSourceClaimVerifier.VerifyAsync(new(authority, execution, inputStream, origin, independent, null), chosen).GetAwaiter().GetResult();
            if (attack == "transform") log.Check(provider.Calls == 1 && decision.Gate == "G3" && !decision.Confirmed,
                id + " deferred transform consumes provider but generic receipt preserves G3");
            var initiallyConfirmed = decision.Confirmed;
            if (attack == "stale") provider.Current = false;
            var outcome = new InteractionOutcome(InteractionOutcome.Observed, "button", "spoofable-locator", null,
                Execution: execution, TemplateOrigin: origin, UiSource: decision);
            var result = attack is "backendInjection" or "missingState" or "backendSuccess" or "backendQueryFailure"
                ? Backend(outcome, attack) : PilotTraceResultBuilder.BuildCurrent(null, outcome, null, false);
            var view = EvidenceView.Build(result, outcome.Tag, outcome.TraceId);
            var sourceCards = view.Cards.Where(card => card.Type == "UI_SOURCE" && card.State == "CONFIRMED").ToArray();
            var expected = c.GetProperty("expectConfirmed").GetBoolean();
            var explicitEdges = view.Cards.Where(card => card.Kind == "edge").All(card => card.Text != "  undefined");
            var prefix = result.IndependentGroups.Single();
            var correctScope = sourceCards.All(card => card.Source?.GetProperty("scope").GetString() == "TEMPLATE_SPAN_ONLY");
            // The A2 dispatch number and spoofable driver locator cannot be
            // copied into the independent source emitter occurrence contract.
            var emitterFields = sourceCards.All(card => card.Source?.GetProperty("occurrence").ValueKind == JsonValueKind.Null &&
                card.Source?.GetProperty("targetSelector").ValueKind == JsonValueKind.Null);
            var rebuiltSource = stream.Evaluate(execution, independent).Primary;
            var exactSource = sourceCards.All(card => card.Source is { } metadata && rebuiltSource is { } checkedSource &&
                metadata.GetProperty("file").GetString() == checkedSource.SourcePath &&
                metadata.GetProperty("repoId").GetString() == checkedSource.RepositoryId &&
                metadata.GetProperty("line").GetInt32() == checkedSource.StartLine &&
                metadata.GetProperty("column").GetInt32() == checkedSource.StartColumn &&
                metadata.GetProperty("endLine").GetInt32() == checkedSource.EndLine &&
                metadata.GetProperty("endColumn").GetInt32() == checkedSource.EndColumn &&
                metadata.GetProperty("subject").GetString() == checkedSource.RuntimeNodeIdentity &&
                metadata.GetProperty("sourceNodeId").GetString() == checkedSource.SourceNodeId &&
                metadata.GetProperty("interactionId").GetString() == authority.ArmId &&
                metadata.GetProperty("snapshotSha256").GetString() == independent.SnapshotSha256 &&
                metadata.GetProperty("sourceSha256").GetString() == independent.Files.Single(f => f.Path == checkedSource.SourcePath && f.RepositoryId == checkedSource.RepositoryId).SourceSha256);
            var wrong = sourceCards.Length > 0 && (!expected || !correctScope || !exactSource);
            log.Check(!wrong && (sourceCards.Length == 1) == expected && explicitEdges && correctScope && emitterFields &&
                (!expected || prefix.Edges.Single().GetProperty("verificationState").GetString() == "CONFIRMED"), id, decision.Gate + " / " + decision.Reason);
            // A failed backend query cannot erase the prefix; no edge connects independent groups.
            log.Check(result.Nodes.All(n => n.GetProperty("type").GetString() != "UI_SOURCE") &&
                (attack == "backendSuccess" || result.Edges.Count == 0) &&
                (attack != "backendInjection" || result.StopReason == BackendInteractionStatus.Mismatch), id + " independent backend group");
            if (attack == "jqueryDispatch") log.Check(execution.RuntimeHandlerExecution == "CONFIRMED" && execution.ApplicationHandler == "UNVERIFIED", id + " application handler not upgraded");
            rows.Add(new { id, gate = attack == "stale" ? "GC" : decision.Gate, reason = prefix.StopReason ?? decision.Reason,
                confirmed = sourceCards.Length, wrongConfirmed = wrong ? 1 : 0, initiallyConfirmed, scope = correctScope });
        }
        var report = Environment.GetEnvironmentVariable("TRACE_UI_SOURCE_RESULTS_PATH");
        if (report is not null) File.WriteAllText(report, JsonSerializer.Serialize(rows, new JsonSerializerOptions { WriteIndented = true }));
    }
    static void SourcePathProtocol(TestLog log)
    {
        foreach (var variant in new[] { "clean", "touched", "subject", "duplicate", "path", "tree", "seal" }) {
            var capability=HostCapability.CreateForTest();
            var a=ExecutionAuthority.Create(capability,true);var key=a.ArmKeyForScript;
            var mac=capability.Mac($"ack|{a.ArmId}|{key}|{Doc}|0|TXCE");
            a.AcceptAck($"ACK|{Doc}|0|TXCE|{mac}");var sequence=0;
            void A2(string body)=>a.OnMessage($"TRACEX1|{a.ArmId}|{key}|{Doc}|0|{++sequence}|{body}");
            A2("SENTINEL|1|1|click");A2("ROOT|1|1|click|1|0|6|0|ELEMENT|button|1|1|1");A2("BIND|1|1|click|1|1|1|1");
            if(variant!="seal")A2("SEAL|1|SEALED|0|1|0|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            var stream=new TemplateOriginStream(a);int counter=0;
            void A3(string body)=>stream.OnMessage($"TRACET1|{a.ArmId}|{key}|{Doc}|0|{++counter}|{body}");
            A3($"BEGIN|{(variant=="tree"?2:1)}|1|1|RUNNING|-|0|0|1");
            var path=$"G8|{(variant=="subject"?43:42)}|{(variant=="path"?"-1":"1,1,0")}|{new string('a',64)}|{(variant=="touched"?1:0)}";
            A3(path);if(variant=="duplicate")A3(path);
            A3("NODE|0|button|1|1|1|0|0|0|0|0|42");A3("END|1|0");
            var read=stream.ReadSourceTarget(a.Evaluate());
            log.Check(variant is "clean" or "touched" ? read!=null&&read.RuntimeId=="42"&&read.Touched==(variant=="touched") : read==null,
                "G8 SAME sealed pre-handler path "+variant);
        }
    }

    private static TraceResult Backend(InteractionOutcome outcome, string attack)
    {
        using var document = JsonDocument.Parse(SyntheticTraceServer.A6NetworkCausality());
        var snapshot = document.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        var set = NetworkCausalitySet.Parse(document.RootElement, snapshot);
        var site = set.Callsites.First(item => item.Support == "SUPPORTED" && item.Method == "GET");
        var arm = outcome.UiSource!.Receipt!.InteractionId;
        var network = new NetworkCausalityEvidence("CONFIRMED", NetworkStatus.Confirmed, arm, Doc + ":0",
            [new NetworkOperation(arm + ":1", 1, 1, NetworkStatus.Confirmed, site.Id, site.Method, site.Route)]);
        if (attack == "backendQueryFailure") return PilotTraceResultBuilder.ComposeSource(BackendInteractionBinding.Stopped(BackendInteractionStatus.Required), outcome with { NetworkCausality = network });
        var anchor = new JsonObject { ["authorityKind"] = "LOCAL_WORKTREE_SNAPSHOT", ["commitHash"] = null,
            ["snapshotSha256"] = snapshot, ["file"] = site.Path, ["sourceSha256"] = site.FileSha256, ["line"] = site.Line, ["column"] = site.Column };
        var consumer = new JsonObject { ["repoId"] = site.Repository, ["httpMethod"] = site.Method, ["path"] = site.Route,
            ["evidenceKey"] = "exact-consumer", ["sourceAnchor"] = anchor.DeepClone() };
        var http = new JsonObject { ["type"] = "HTTP", ["verificationState"] = "CONFIRMED", ["repoId"] = site.Repository,
            ["method"] = site.Method, ["pathname"] = site.Route, ["evidenceKey"] = "exact-consumer", ["sourceAnchor"] = anchor.DeepClone() };
        var other = new JsonObject { ["type"] = attack == "backendInjection" ? "UI_SOURCE" : "CONTROLLER", ["verificationState"] = "CONFIRMED" };
        var edge = new JsonObject { ["type"] = "ROUTES_TO", ["verificationState"] = "CONFIRMED" };
        if (attack == "missingState") edge.Remove("verificationState");
        var graph = new JsonObject { ["nodes"] = new JsonArray(http, other), ["edges"] = new JsonArray(edge),
            ["level"] = "TRACE_STOPPED", ["stopReason"] = "STATIC_SERVICE_UNVERIFIED", ["commitLabel"] = "snapshot" };
        var body = new JsonObject { ["schemaVersion"] = "trace.pilot.backend-interaction/1", ["snapshotSha256"] = snapshot,
            ["callsiteId"] = site.Id, ["matchCount"] = 1, ["candidates"] = new JsonArray(new JsonObject { ["consumer"] = consumer, ["graph"] = graph }) };
        return PilotTraceResultBuilder.BuildCurrent(JsonSerializer.SerializeToElement(body), outcome with { NetworkCausality = network }, set, true);
    }
}
