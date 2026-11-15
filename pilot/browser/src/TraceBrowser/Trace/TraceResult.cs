using System.Text.Json;

namespace Trace.Browser.Trace;

/// <summary>
/// The evidence slice result the operator is shown, in the exact shape the
/// DevTools panel renders. Nodes and edges stay as raw JSON: the browser is a
/// renderer, not a second opinion (V10 section 11).
/// </summary>
internal sealed class TraceResult
{
    public required string? Level { get; init; }
    public required string? StopReason { get; init; }
    public required string? CommitLabel { get; init; }
    public required IReadOnlyList<JsonElement> Nodes { get; init; }
    public required IReadOnlyList<JsonElement> Edges { get; init; }

    /// <summary>
    /// Host backend composition only: the validated outcome of the static tail after
    /// the bound HTTP consumer, kept apart from the current-interaction bridge status.
    /// Never read from slice JSON.
    /// </summary>
    public IReadOnlyList<TraceResult> IndependentGroups { get; init; } = [];
    public string? StaticGraphLevel { get; init; }
    public string? StaticStopReason { get; init; }

    public static TraceResult FromJson(JsonElement value) => FromJson(value, null, null);

    public static TraceResult FromJson(JsonElement value, string? staticGraphLevel, string? staticStopReason) => new()
    {
        Level = Js.AsString(Js.Get(value, "level")),
        StopReason = Js.AsString(Js.Get(value, "stopReason")),
        CommitLabel = Js.AsString(Js.Get(value, "commitLabel")),
        Nodes = Elements(value, "nodes"),
        Edges = Elements(value, "edges"),
        StaticGraphLevel = staticGraphLevel,
        StaticStopReason = staticStopReason
    };

    private static IReadOnlyList<JsonElement> Elements(JsonElement value, string property)
    {
        var found = Js.Get(value, property);
        if (!Js.IsArray(found)) return Array.Empty<JsonElement>();
        return found!.Value.EnumerateArray().ToList();
    }
}

/// <summary>
/// Raised where panel.js would throw a TypeError on a malformed binding. The
/// caller fails closed; it never renders a partial chain as if it were proven.
/// </summary>
internal sealed class TraceRenderException : Exception
{
    public TraceRenderException(string message) : base(message)
    {
    }
}
