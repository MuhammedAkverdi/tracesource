using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Trace.Browser.Trace;

/// <summary>
/// Port of `buildPilotTraceResult` from apps/devtools-extension/panel.js.
///
/// Selection is exact traceId equality and nothing else. There is no new matcher,
/// no fuzzy source mapping and no inference: a slice that does not resolve to
/// exactly one item becomes TRACE_STOPPED, exactly as it does in the panel
/// (V10 sections 5, 10 and 11).
/// </summary>
internal static class PilotTraceResultBuilder
{
    // The legacy Build below reads STATIC analysis only (golden/parity tooling).
    // Product interactions must use the host's current-operation composition.
    public static TraceResult BuildCurrent(JsonElement? slice, InteractionOutcome outcome, NetworkCausalitySet? set, bool registryReady) =>
        ComposeSource(BackendInteractionBinding.Build(slice, outcome, set, registryReady), outcome);

    public static TraceResult ComposeSource(TraceResult backend, InteractionOutcome outcome)
    {
        var decision = outcome.UiSource;
        if (decision is null) return backend; // legacy host fixtures carry no source proof
        if (decision.Gate == "PASS" && !decision.Confirmed)
            decision = UiSourceClaimDecision.Unverified("GC", "UNVERIFIED_UI_SOURCE_STALE_COMPLETION");
        var proven = decision.Confirmed && outcome.Status is InteractionOutcome.Captured or InteractionOutcome.Observed;
        var s = decision.Source;
        var source = proven && s is not null
            ? TraceResult.FromJson(JsonSerializer.SerializeToElement(new {
                level = "UI_SOURCE", stopReason = "UI_SOURCE_CONFIRMED", commitLabel = "template source snapshot",
                nodes = new object[] {
                    new { type = "UI_ELEMENT", verificationState = "CONFIRMED", interactionId = decision.Receipt!.InteractionId, subject = s.RuntimeNodeIdentity },
                    new { type = "UI_SOURCE", verificationState = "CONFIRMED", repoId = s.RepositoryId, file = s.SourcePath,
                        line = s.StartLine, column = s.StartColumn, endLine = s.EndLine, endColumn = s.EndColumn,
                        snapshotSha256 = s.AnalyzedSnapshotSha256, sourceSha256 = decision.Receipt.SourceHash,
                        subject = s.RuntimeNodeIdentity, interactionId = decision.Receipt.InteractionId,
                        documentGeneration = s.RuntimeDocumentGeneration, sourceNodeId = s.SourceNodeId,
                        occurrence = decision.Occurrence, targetSelector = decision.TargetSelector, scope = "TEMPLATE_SPAN_ONLY" }
                }, edges = new[] { new { type = "MAPS_TO", verificationState = "CONFIRMED" } }
            }))
            : TraceResult.FromJson(JsonSerializer.SerializeToElement(new {
                level = "UNVERIFIED", stopReason = decision.Reason, commitLabel = "template source snapshot",
                nodes = new[] { new { type = "UI_SOURCE_AUTHORITY", verificationState = "UNVERIFIED", name = decision.Gate + " / " + decision.Reason } }, edges = Array.Empty<object>()
            }));
        // Separate render groups: no UI_SOURCE -> HTTP edge has been proven.
        return new TraceResult { Level = backend.Level, StopReason = backend.StopReason, CommitLabel = backend.CommitLabel,
            Nodes = backend.Nodes, Edges = backend.Edges, StaticGraphLevel = backend.StaticGraphLevel, StaticStopReason = backend.StaticStopReason,
            IndependentGroups = [source] };
    }

    private static readonly Regex OperationSignature =
        new(@"^([A-Z]+) (/\S*)$", RegexOptions.Compiled | RegexOptions.CultureInvariant);

    /// <summary>Returns null where the panel returns null: bridge.bindings is not an array.</summary>
    public static TraceResult? Build(JsonElement? pilotEvidence, string traceId)
    {
        var bridge = Js.Get(pilotEvidence, "bridge");
        var bindings = Js.Get(bridge, "bindings");
        if (!Js.IsArray(bindings)) return null;

        var graphs = Js.Get(bridge, "interactionGraphs");
        if (Js.IsArray(graphs))
        {
            var matched = graphs!.Value.EnumerateArray()
                .Where(graph => Js.AsString(Js.Get(graph, "traceId")) == traceId)
                .ToList();
            if (matched.Count == 1) return TraceResult.FromJson(matched[0]);

            // Unverified UI element only. The panel claims no chain here, and
            // neither does the browser.
            return Synthesized(
                stopReason: matched.Count > 1 ? "AMBIGUOUS_PILOT_INTERACTION" : "NO_AUTHENTICATED_TRACE_ID",
                uiElementState: "UNVERIFIED",
                traceId: traceId,
                commitLabel: "source evidence");
        }

        var matches = bindings!.Value.EnumerateArray().Where(binding =>
        {
            if (Js.AsString(Js.Get(binding, "verificationState")) != "CONFIRMED") return false;
            var elements = Js.Get(Js.Get(binding, "consumer"), "traceElements");
            if (!Js.IsArray(elements)) return false;
            return elements!.Value.EnumerateArray()
                .Any(element => Js.AsString(Js.Get(element, "traceId")) == traceId);
        }).ToList();

        if (matches.Count != 1)
        {
            return Synthesized(
                stopReason: matches.Count > 1 ? "AMBIGUOUS_PILOT_INTERACTION" : "NO_EXACT_PILOT_INTERACTION_BINDING",
                uiElementState: "CONFIRMED",
                traceId: traceId,
                commitLabel: "multi-repo");
        }

        var match = matches[0];
        var consumer = Js.Get(match, "consumer");
        var provider = Js.Get(match, "provider");
        var contract = Js.Get(match, "contract");

        // panel.js dereferences binding.contract here, so a binding without one
        // throws a TypeError in the panel. The browser fails closed at the same
        // point rather than rendering something the panel would not.
        if (contract is not { ValueKind: JsonValueKind.Object })
        {
            throw new TraceRenderException("MALFORMED_PILOT_INTERACTION_BINDING");
        }

        var traceElement = Js.Get(consumer, "traceElements")!.Value.EnumerateArray()
            .Select(element => (JsonElement?)element)
            .FirstOrDefault(element => Js.AsString(Js.Get(element, "traceId")) == traceId);

        var signature = OperationSignature.Match(Js.AsString(Js.Get(contract, "operationSignature")) ?? string.Empty);
        var sourceAnchor = Js.Get(traceElement, "sourceAnchor");
        if (!Js.Truthy(sourceAnchor) || !signature.Success)
        {
            return Synthesized("MALFORMED_PILOT_INTERACTION_BINDING", "CONFIRMED", traceId, "multi-repo");
        }

        var consumerCommit = Js.AsString(Js.Get(consumer, "repoCommit"));
        var providerCommit = Js.AsString(Js.Get(provider, "repoCommit"));
        if (consumerCommit is null || providerCommit is null)
        {
            // `repoCommit.slice(0, 8)` throws in the panel for a snapshot-bound null.
            throw new TraceRenderException("MALFORMED_PILOT_INTERACTION_BINDING");
        }

        var providerAnchor = Js.Get(provider, "sourceAnchor");

        // `{ type: 'UI_SOURCE', ...traceElement.sourceAnchor, verificationState }`
        var uiSource = new JsonObject { ["type"] = "UI_SOURCE" };
        if (sourceAnchor is { ValueKind: JsonValueKind.Object } anchor)
        {
            foreach (var property in anchor.EnumerateObject())
            {
                uiSource[property.Name] = JsonNode.Parse(property.Value.GetRawText());
            }
        }
        uiSource["verificationState"] = "CONFIRMED";

        var nodes = new JsonArray
        {
            new JsonObject
            {
                ["type"] = "UI_ELEMENT",
                ["traceId"] = traceId,
                ["verificationState"] = "CONFIRMED"
            },
            uiSource,
            new JsonObject
            {
                ["type"] = "HTTP",
                ["method"] = signature.Groups[1].Value,
                ["pathname"] = signature.Groups[2].Value,
                ["repoId"] = Node(Js.Get(consumer, "repoId")),
                ["verificationState"] = "CONFIRMED"
            },
            new JsonObject
            {
                ["type"] = "CONTRACT",
                ["contractId"] = Node(Js.Get(contract, "contractId")),
                ["operationSignature"] = Node(Js.Get(contract, "operationSignature")),
                ["verificationState"] = "CONFIRMED"
            },
            new JsonObject
            {
                ["type"] = "CONTROLLER",
                ["file"] = Node(Js.Get(providerAnchor, "file")),
                ["line"] = Node(Js.Get(providerAnchor, "line")),
                ["column"] = Node(Js.Get(providerAnchor, "column")),
                ["identity"] = Node(Js.Get(provider, "handlerId")),
                ["repoId"] = Node(Js.Get(provider, "repoId")),
                ["verificationState"] = "CONFIRMED"
            }
        };

        var edges = new JsonArray();
        foreach (var type in new[] { "MAPS_TO", "CALLS", "BINDS_EXACT_CONTRACT", "ROUTES_TO" })
        {
            edges.Add(new JsonObject { ["type"] = type, ["verificationState"] = "CONFIRMED" });
        }

        var label = Js.Str(Js.Get(consumer, "repoId")) + ":" + Slice8(consumerCommit) +
            " → " + Js.Str(Js.Get(provider, "repoId")) + ":" + Slice8(providerCommit);

        return TraceResult.FromJson(Parse(new JsonObject
        {
            ["level"] = "TRACE_STOPPED",
            ["stopReason"] = "DOWNSTREAM_DOTNET_SERVICE_DATA_LINK_UNSUPPORTED",
            ["nodes"] = nodes,
            ["edges"] = edges,
            ["commitLabel"] = label
        }));
    }

    private static string Slice8(string value) => value.Length <= 8 ? value : value[..8];

    private static JsonNode? Node(JsonElement? value) =>
        value is { } element ? JsonNode.Parse(element.GetRawText()) : null;

    private static TraceResult Synthesized(string stopReason, string uiElementState, string traceId, string commitLabel) =>
        TraceResult.FromJson(Parse(new JsonObject
        {
            ["level"] = "TRACE_STOPPED",
            ["stopReason"] = stopReason,
            ["nodes"] = new JsonArray
            {
                new JsonObject
                {
                    ["type"] = "UI_ELEMENT",
                    ["traceId"] = traceId,
                    ["verificationState"] = uiElementState
                }
            },
            ["edges"] = new JsonArray(),
            ["commitLabel"] = commitLabel
        }));

    private static JsonElement Parse(JsonNode node) =>
        JsonDocument.Parse(node.ToJsonString()).RootElement.Clone();
}
