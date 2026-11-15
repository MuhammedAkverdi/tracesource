using System.Text.Json;
using System.Text.Json.Serialization;

namespace Trace.Browser.Trace;

internal sealed class ObserveSummaryCardView
{
    [JsonPropertyName("headline")] public string? Headline { get; init; }
    [JsonPropertyName("httpSummary")] public string? HttpSummary { get; init; }
    [JsonPropertyName("actionSummary")] public string? ActionSummary { get; init; }
    [JsonPropertyName("writtenSummary")] public string? WrittenSummary { get; init; }
    [JsonPropertyName("readSummary")] public string? ReadSummary { get; init; }
    [JsonPropertyName("note")] public string? Note { get; init; }
    [JsonPropertyName("warning")] public string? Warning { get; init; }
    [JsonPropertyName("isObserved")] public bool IsObserved { get; init; }
    [JsonPropertyName("confidence")] public double? Confidence { get; init; }
    [JsonPropertyName("confidenceBadge")] public string? ConfidenceBadge { get; init; }
    [JsonPropertyName("reviewRequired")] public bool ReviewRequired { get; init; }
}

internal sealed class ObserveTableItemView
{
    [JsonPropertyName("table")] public string? Table { get; init; }
    [JsonPropertyName("category")] public string? Category { get; init; }
    [JsonPropertyName("operationLabel")] public string? OperationLabel { get; init; }
    [JsonPropertyName("allOperationsLabel")] public string? AllOperationsLabel { get; init; }
    [JsonPropertyName("location")] public string? Location { get; init; }
    [JsonPropertyName("sourceLabel")] public string? SourceLabel { get; init; }
    [JsonPropertyName("isCommonRead")] public bool IsCommonRead { get; init; }
    [JsonPropertyName("isAmbiguous")] public bool IsAmbiguous { get; init; }
}

internal sealed class ClickHistoryItemView
{
    [JsonPropertyName("seq")] public int Seq { get; init; }
    [JsonPropertyName("label")] public string? Label { get; init; }
    [JsonPropertyName("status")] public string? Status { get; init; }
    [JsonPropertyName("isCurrent")] public bool IsCurrent { get; init; }
}

internal sealed class ObserveChainStepView
{
    [JsonPropertyName("kind")] public string? Kind { get; init; }
    [JsonPropertyName("labelTr")] public string? LabelTr { get; init; }
    [JsonPropertyName("sourceLabelTr")] public string? SourceLabelTr { get; init; }
    [JsonPropertyName("isObserved")] public bool IsObserved { get; init; }
    [JsonPropertyName("confidence")] public double? Confidence { get; init; }
    [JsonPropertyName("reviewRequired")] public bool ReviewRequired { get; init; }
    [JsonPropertyName("title")] public string? Title { get; init; }
    [JsonPropertyName("location")] public string? Location { get; init; }
    [JsonPropertyName("sideCallCategory")] public string? SideCallCategory { get; init; }
    [JsonPropertyName("reasonTooltips")] public IReadOnlyList<string>? ReasonTooltips { get; init; }
}

/// <summary>One rendered row: an edge label, or an evidence node card.</summary>
internal sealed class EvidenceCard
{
    [JsonPropertyName("kind")] public required string Kind { get; init; }

    /// <summary>Edge rows only: the exact label text the panel writes.</summary>
    [JsonPropertyName("text")] public string? Text { get; init; }

    /// <summary>Node rows only: the node type, its verification state and its content.</summary>
    [JsonPropertyName("type")] public string? Type { get; init; }
    [JsonPropertyName("state")] public string? State { get; init; }
    [JsonPropertyName("content")] public string? Content { get; init; }
    [JsonPropertyName("source")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public JsonElement? Source { get; init; }
    [JsonPropertyName("controller")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public JsonElement? Controller { get; init; }
}

/// <summary>
/// Port of `renderGraph` from apps/devtools-extension/panel.js, reduced to the
/// values it writes into the DOM.
///
/// Keeping this a pure view model is what lets V10 section 11 be tested: the
/// browser and the DevTools panel are compared on identical synthetic slices, and
/// any drift shows up as a card mismatch rather than as a quietly different UI.
/// The state shown per node is whatever the slice carried; this code never turns
/// an UNVERIFIED or TRACE_STOPPED node into a CONFIRMED one.
/// </summary>
internal sealed class EvidenceView
{
    [JsonPropertyName("metaTag")] public required string MetaTag { get; init; }
    [JsonPropertyName("metaId")] public required string MetaId { get; init; }
    [JsonPropertyName("metaCommit")] public required string MetaCommit { get; init; }
    [JsonPropertyName("statusLevel")] public required string StatusLevel { get; init; }
    [JsonPropertyName("statusReason")] public required string StatusReason { get; init; }
    [JsonPropertyName("cards")] public required IReadOnlyList<EvidenceCard> Cards { get; init; }

    [JsonPropertyName("summaryCard")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ObserveSummaryCardView? SummaryCard { get; init; }

    [JsonPropertyName("clickHistory")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<ClickHistoryItemView>? ClickHistory { get; init; }

    [JsonPropertyName("currentSeq")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? CurrentSeq { get; init; }

    [JsonPropertyName("staticEnrichmentPending")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool StaticEnrichmentPending { get; init; }

    [JsonPropertyName("writtenTables")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<ObserveTableItemView>? WrittenTables { get; init; }

    [JsonPropertyName("specificReadTables")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<ObserveTableItemView>? SpecificReadTables { get; init; }

    [JsonPropertyName("commonReadTables")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<ObserveTableItemView>? CommonReadTables { get; init; }

    [JsonPropertyName("ambiguousTables")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<ObserveTableItemView>? AmbiguousTables { get; init; }

    [JsonPropertyName("mainChain")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<ObserveChainStepView>? MainChain { get; init; }

    [JsonPropertyName("sideCalls")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<ObserveChainStepView>? SideCalls { get; init; }

    [JsonPropertyName("technicalDetails")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<string>? TechnicalDetails { get; init; }

    [JsonPropertyName("copyText")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? CopyText { get; init; }

    [JsonPropertyName("exportJson")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExportJson { get; init; }

    [JsonPropertyName("exportMarkdown")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExportMarkdown { get; init; }

    public static EvidenceView Build(TraceResult result, string? tagName, string? traceId)
    {
        var cards = new List<EvidenceCard>();

        foreach (var group in result.IndependentGroups)
        {
            cards.AddRange(Build(group, tagName, traceId).Cards);
            // A group label is not an evidence edge or an inferred source-to-HTTP relation.
            cards.Add(new EvidenceCard { Kind = "node", Type = "INDEPENDENT BACKEND EVIDENCE", State = "UNVERIFIED", Content = "Bagimsiz backend kaniti" });
        }
        for (var i = 0; i < result.Nodes.Count; i++)
        {
            if (i > 0)
            {
                // `edgeEl.textContent = '  ' + edge.type` — two spaces, and the JS
                // coercion of an absent type.
                var edge = i - 1 < result.Edges.Count ? (JsonElement?)result.Edges[i - 1] : null;
                cards.Add(new EvidenceCard { Kind = "edge", Text = "  " + Js.Str(edge, "type") });
            }

            var node = result.Nodes[i];
            var declared = Js.AsString(Js.Get(node, "verificationState"));
            var state = Js.Truthy(Js.Get(node, "verificationState"))
                ? declared
                : (result.Level == "CONFIRMED" ? "CONFIRMED" : "UNVERIFIED");

            cards.Add(new EvidenceCard
            {
                Kind = "node",
                Type = Js.Str(node, "type"),
                State = state,
                Controller = ControllerMetadata(node, declared),
                Source = Js.AsString(Js.Get(node, "type")) == "UI_SOURCE" &&
                    Js.AsString(Js.Get(node, "scope")) == "TEMPLATE_SPAN_ONLY" ? node.Clone() : null,
                Content = NodeFormatter.Format(node)
            });
        }

        if (result.Level == "TRACE_STOPPED")
        {
            // The break in the chain is shown exactly as the panel shows it.
            cards.Add(new EvidenceCard { Kind = "edge", Text = "  ?" });
            cards.Add(new EvidenceCard
            {
                Kind = "node",
                Type = "TRACE STOPPED",
                State = "STOPPED",
                Content = "Reason: " + JsStopReason(result)
            });
        }
        else if (result.StaticGraphLevel == "TRACE_STOPPED")
        {
            // Host backend composition: the bridge stays as carried; the static tail
            // after the bound HTTP consumer stopped, with its own exact reason.
            cards.Add(new EvidenceCard { Kind = "edge", Text = "  ?" });
            cards.Add(new EvidenceCard
            {
                Kind = "node",
                Type = "STATIC BACKEND CHAIN",
                State = "STOPPED",
                Content = "TRACE_STOPPED / " + result.StaticStopReason
            });
        }

        return new EvidenceView
        {
            MetaTag = "<" + (string.IsNullOrEmpty(tagName) ? "unknown" : tagName) + ">",
            MetaId = Js.Truncate(traceId),
            MetaCommit = string.IsNullOrEmpty(result.CommitLabel) ? "unknown" : result.CommitLabel,
            StatusLevel = result.Level ?? "undefined",
            StatusReason = result.StopReason ?? string.Empty,
            Cards = cards
        };
    }

    /// <summary>`'Reason: ' + result.stopReason` keeps JS coercion for an absent reason.</summary>
    private static string JsStopReason(TraceResult result) => result.StopReason ?? "undefined";

    // Copies the identity carried by the S2 runtime witness. View-level fallback
    // state and formatted text cannot supply a controller identity.
    private static JsonElement? ControllerMetadata(JsonElement node, string? declared)
    {
        if (declared != "CONFIRMED" || Js.AsString(Js.Get(node, "type")) != "CONTROLLER" ||
            Js.AsString(Js.Get(node, "role")) != "WEB") return null;
        return JsonSerializer.SerializeToElement(new {
            role = "WEB",
            controller = Js.AsString(Js.Get(node, "controller")),
            action = Js.AsString(Js.Get(node, "action")),
            httpMethod = Js.AsString(Js.Get(node, "httpMethod")),
            file = Js.AsString(Js.Get(node, "file"))
        });
    }
}
